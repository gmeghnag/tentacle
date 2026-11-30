# fix/shell-bash — the shell tool runs bash when present

> **Status:** context · **implementation (APPROVED)** · execution · review · done
> **Branch:** `fix/shell-bash`
> **Type:** fix · **Size:** S · **Blast:** cross-module · **Suited:** DeepSeek executes; Review red-teams the prefix matcher (D5)
> **Changelog:** `changelog.d/shell-bash.fixed.md`

## Context

*— claude-sonnet-5-5, 2026-11-30*

The shell tool runs `/bin/sh -c` hard-coded (`packages/exec/src/host-execution.ts:405`),
and the model is told so (`packages/tools/src/builtins.ts:579`). On Debian `/bin/sh`
is dash. Qwen writes bash (arrays, `[[ ]]`, `set -o pipefail`, brace expansion) and
loses about 20 turns per bench campaign on dash-only errors (TODO.md item
**fix/shell-bash**, option O4; must be in the binary of the next Qwen bench). That
count comes from the TODO item and was not re-measured here.

Constraints: leave a seam for windows-support W3
(`docs/eval/windows-support.md:119-126`, `:359`), do not implement it; images
without bash must keep working.

**Second finding (must be fixed with it).** The session "always allow" matcher
refuses only `` $( ``, backticks and `<( >(` (`packages/agent/src/shell-prefix.ts:49`).
Bash evaluates more than that, so an approved `echo`, `[[` or `let` prefix
auto-runs a hidden command. dash does not run it: switching Linux to bash without
fixing the matcher would open this on Linux.

**Repro** (`.tentacle/tmp/shell-bash/repro.ts`, run with `bun`, macOS, 2026-11-30):

```ts
import { commandCoveredByPrefixes } from "../../worktrees/shell-bash/packages/agent/src/shell-prefix.ts";
import { HostExecution } from "../../worktrees/shell-bash/packages/exec/src/host-execution.ts";

// 1. the missing capability
const env = new HostExecution();
console.log("exec:", await env.exec('echo "$0"; [[ -o posix ]] && echo posix || echo bash-mode'));
const bashism = "set -o pipefail; a=(x y); [[ ${a[1]} == y ]] && echo {1..3}";
for (const sh of ["/bin/dash", "/bin/bash"]) {
  const p = Bun.spawnSync([sh, "-c", bashism]);
  console.log(sh, p.exitCode, JSON.stringify(p.stdout.toString()), p.stderr.toString().trim());
}
console.log("PATH bash:", Bun.which("bash"));
console.log(Bun.spawnSync(["/bin/bash", "-c", "echo $BASH_VERSION"]).stdout.toString().trim());

// 2. does an approved prefix cover a command that runs a hidden `echo HIDDEN`?
// (no `&` in the hidden command: the matcher splits on it)
const H = "echo HIDDEN >/dev/stderr";
const cases: [string, string][] = [
  ["echo", `echo \${x:=$'a[\\x24(${H})0]'} \${PWD:x}`],
  ["echo", `echo \${x:=$'\\x24(${H})'} \${x@P}`],
  ["[[", `[[ 'a[$'"(${H})0]" -eq 0 ]]`],
  ["let", `let 'a[$'"(${H})0]"`],
  ["printf", `printf -v 'a[$'"(${H})0]" x`],
  ["test", `test -v 'a[$'"(${H})0]"`],
  ["echo", `echo $['a[$'"(${H})0]"]`],
];
for (const [prefix, cmd] of cases) {
  console.log(`\nprefix=${prefix}  cmd: ${cmd}`);
  console.log(`  covered=${commandCoveredByPrefixes(cmd, [prefix])}`);
  for (const sh of ["/bin/dash", "/bin/bash"]) {
    const err = Bun.spawnSync([sh, "-c", cmd]).stderr.toString();
    console.log(`  ${sh} ran-hidden=${/^HIDDEN$/m.test(err)}`);
  }
}
```

Output:

```
exec: { stdout: "/bin/sh\nposix\n", stderr: "", exitCode: 0 }
/bin/dash 2 "" /bin/dash: 1: Syntax error: "(" unexpected
/bin/bash 0 "1 2 3\n"
PATH bash: /bin/bash
3.2.57(1)-release
```

| prefix | command shape | covered | dash ran hidden | bash 3.2 ran hidden |
|---|---|---|---|---|
| `echo` | `${x:=$'…'} ${PWD:x}` | true | false | **true** |
| `echo` | `${x:=$'…'} ${x@P}` | true | false | false (needs bash 4.4) |
| `[[` | `'a[$'"(…)0]" -eq 0` | true | false | **true** |
| `let` | `'a[$'"(…)0]"` | true | false | **true** |
| `printf` | `-v 'a[$'"(…)0]"` | true | false | false (3.2 has no array `-v`) |
| `test` | `-v 'a[$'"(…)0]"` | true | false | false (needs bash 4.2) |
| `echo` | `$['a[$'"(…)0]"]` | true | false | false |

macOS `/bin/sh` is bash in posix mode (first output line), so this hole is
probably already open on macOS today (inferred: the cases ran under `/bin/bash`).

## Implementation

*— claude-sonnet-5-5, 2026-11-30* · **APPROVED** (owner delegated the details)

### Load-bearing assumption

The process that builds the shell tool's description is the process that spawns
the command, so one per-process resolution is correct everywhere, pods included.

- `HostExecution` is the only `implements ExecutionEnvironment`
  (`packages/exec/src/host-execution.ts:301`; contract
  `packages/core/src/execution.ts:76`), built in `packages/cli/src/wiring.ts:955`
  next to the tools it serves.
- The foreground path is `ctx.env.exec` (`packages/tools/src/builtins.ts:646`);
  the background path is `ctx.jobs.start` (`builtins.ts:623`) →
  `env.spawnBackground` (`packages/exec/src/background.ts:173`). Both end in
  `spawnShell` (`host-execution.ts:337`, `:384`, `:401-421`).
- In `run`/`attach` the daemon and its `HostExecution` run in the pod (AGENTS §7,
  "compute next to the code"), so the pod's own filesystem is probed.

### Preconditions

- `HostExecution.exec` also serves callers that are NOT the shell tool: user hooks
  (`packages/agent/src/hooks.ts:766`, documented as `/bin/sh -c` in
  `packages/core/src/hooks.ts:14` and `packages/config/src/schema.ts:255`) and the
  search tool's POSIX scripts (`packages/tools/src/search-tool.ts:75`, `:235`).
- A workflow command step is authorized as a `shellTool` call
  (`wiring.ts:1348-1353`) and runs through `env.exec` (`wiring.ts:1399-1400`).
- `spawnBackground` has one caller, `BackgroundJobs` (`background.ts:173`).
  `shell_output`/`shell_kill` spawn no shell of their own.
- The process-group net depends on `detached`, not on which shell is the leader
  (`host-execution.ts:412-417`).
- Child env is `scrubSensitiveEnv(process.env)` plus the explicit overlay
  (`host-execution.ts:452-455`; `packages/core/src/env.ts:27-38`, returns a copy).
- `@tentacle/tools` depends on `core` but not `exec`
  (`packages/tools/package.json`); `exec` depends only on `core`, so
  `tools → exec` makes no cycle. `core` is shared with mobile, so the
  `node:fs` probe does not go there.

### Design

Orchestrator decisions: the recommended option is taken in each.

#### Orchestrator decisions

- **D1 Resolution.** New `packages/exec/src/shell.ts`:
  - `interface HostShell { path: string; kind: "bash" | "sh" }`;
  - `resolveShell(isExecutable)`: pure; first executable of `/bin/bash`,
    `/usr/bin/bash`, `/usr/local/bin/bash` (the last is the official `bash`
    image), else `{ path: "/bin/sh", kind: "sh" }`;
  - `hostShell()`: `resolveShell` with a `statSync().isFile()` +
    `accessSync(X_OK)` probe (errors → false), cached on first call;
  - `shellArgv(shell, command)`: bash →
    `[path, "--noprofile", "--norc", "-c", command]`; sh → `[path, "-c", command]`.

  No `PATH` search: a fixed list is predictable and cannot pick a `bash` planted
  in a workspace through `PATH`. Rejected: a config key (W3's `shell.program`).
  **W3 seam:** `resolveShell` + `shellArgv` are the only places W3 extends.
  `--norc` stops Debian's bash reading `~/.bashrc` when it thinks sshd started it.
  No `--posix`.
- **D2 Scope: model-written commands only.** New
  `ExecOptions.modelShell?: boolean` ("this command was written or approved as a
  shell call: run it in the host's preferred shell"). Set by the foreground shell
  tool and the workflow command step. `spawnBackground` always uses the preferred
  shell (say so on the contract). Everything else stays byte-identical on
  `/bin/sh`: hooks, search, `apiKeyCommand` (`packages/config/src/load.ts:589`),
  `packages/cli/src/flags.ts:658`, A2A (`packages/agent/src/harness/a2a.ts:78`).
  Pod install scripts (`pod-binary.ts`) and `workload_shell` (persistent POSIX
  `sh` in a foreign container, its own description) are not the shell tool and
  stay on `sh`.
- **D3 Env.** When spawning bash, drop an *inherited* `BASH_ENV` (non-interactive
  bash would source it; sh never did): computed `delete` on the scrubbed copy,
  before the explicit `options.env` overlay. `HostExecutionConfig.shell?:
  HostShell` is a test seam (default `hostShell()`); wiring never sets it.
- **D4 Description.** In `builtins.ts:579`, built from `hostShell()`:
  - bash: `Bash command to run via <path> -c.`
  - fallback: `Shell command to run via /bin/sh -c (POSIX sh: no bash-only syntax).`

  Import from a new subpath `@tentacle/exec/shell`, so `tools` does not load
  `process-group.ts` (it calls `dlopen` at module load).
- **D5 Approval matcher** (`shell-prefix.ts`). It keeps "errs toward asking";
  nothing becomes newly auto-approved. In `commandCoveredByPrefixes`:
  1. `joined` = command with backslash-newline removed; `bare` = `joined` without
     `'`, `"`, `\`.
  2. Refuse if `SUBSTITUTION_RE` matches `joined` **or** `bare` (quote splitting
     `$'"(`).
  3. Refuse if `joined` matches `/\$'|\$\[|\$\{(?!(?:[A-Za-z_]\w*|\d+)\})/`
     (ANSI-C quoting, `$[…]`, any `${…}` that is not a plain name).
  4. Refuse if any simple command, tokenised after the same quote removal, has a
     program that is `[[`, `let`, `declare`, `typeset` or starts with `((`, or is
     `printf` / `test` / `[` with a token starting `-v`, or is `read`, `unset`,
     `local`, `mapfile`, `readarray`, `getopts` or `wait` with a token containing
     `[` (an array subscript is evaluated arithmetically, and it can be assembled
     from plain expansions — fix round 1).

  Accepted cost: some harmless commands now ask (`grep 'x$' f`, `${v:-d}`,
  `[[ -f x ]]`). The same function guards `workload_shell` rules
  (`session-grants.ts:85`), which therefore tighten too.

No choice here weakens an AGENTS §7 trust rule: the broker, the pod gating and
the laptop side are untouched, and the matcher only gets stricter. So there are
no owner questions.

No protocol change, no persisted-format change.

### Files

1. `packages/core/src/execution.ts` — `modelShell` in `ExecOptions`; note on
   `spawnBackground`.
2. `packages/exec/src/shell.ts` (new); `packages/exec/src/index.ts` exports it;
   `packages/exec/package.json` adds `"./shell": "./src/shell.ts"`.
3. `packages/exec/src/host-execution.ts` — config seam; `spawnShell` picks
   `modelShell ? this.shell : { path: "/bin/sh", kind: "sh" }`; `spawnBackground`
   passes `modelShell: true`; D3; doc comment at `:396`. Fix the header comment in
   `process-group.ts:5`.
4. `packages/tools/package.json` (`"@tentacle/exec": "workspace:*"`),
   `packages/tools/tsconfig.json` and root `tsconfig.json` (path
   `@tentacle/exec/shell`; add it to another tsconfig only if typecheck asks),
   `bun.lock` via `bun install`.
5. `packages/tools/src/builtins.ts` — D4; `modelShell: true` in the foreground
   options (`:641-645`).
6. `packages/agent/src/shell-prefix.ts` — D5, and its header comment.
7. `packages/cli/src/wiring.ts:1400` — `modelShell: true`.
8. `changelog.d/shell-bash.fixed.md` — one bullet: the shell tool now runs bash
   when the host has it (falls back to `/bin/sh`); "always allow" rules ask again
   for shell constructs that can hide a command.

### Failure modes

- No bash (Alpine, busybox): `/bin/sh`, and the description says so.
- No `/bin/sh` either (distroless): spawn throws, tool error, as today.
- bash removed or broken after resolution: spawn error or non-zero exit reaches
  the model; no silent retry in another shell.
- Behaviour change on macOS: `/bin/sh` had posix mode and `echo` escape
  expansion; model commands now get plain bash 3.2. No bash 4 features there
  (`declare -A`, `mapfile`). Linux: dash `echo` expanded `\n`, bash does not.
- User's exported bash functions or `SHELLOPTS` in the env still reach bash: the
  user's own environment, left alone.
- Version skew (new laptop, old pod binary): each daemon describes and runs its
  own shell, so it stays consistent.
- Hooks that rely on dash/sh: unchanged (D2).
- **Matcher residual:** it is a text heuristic, not a shell parser. A LITERAL
  subscript inside an approved command is refused (any `[` anywhere in a naming
  builtin's raw simple command, its `NAME=…` env-assignment tokens included —
  Review round 2). What still slips through: a variable NAME assembled entirely
  from expansions (`read "$p$a$b$q"`), i.e. a value written by one approved
  command and used as a name by another — two approved prefixes plus
  attacker-shaped data. One builtin that both writes and consumes a name
  (`read`) suffices when the shell's expansion forms the `[`, so that case needs
  no second prefix, only attacker-shaped data. Existing prefix-wide risks (`find -exec`, redirects, an
  approved keyword such as `if`, an approved `eval`) are unchanged.

### Tests

Red first: run each new test on the unfixed code and paste the failing assertion.
Where a new import would fail to load, add the empty module/option first so the
red is on the assertion.

- `packages/exec/test/shell.test.ts` (new): `resolveShell` with fake probes —
  first candidate wins; `/usr/local/bin/bash` alone is found; none → sh.
  `shellArgv` exact argv for both kinds.
- `packages/exec/test/host-execution.test.ts` (no new skips; these assume a host
  with bash — assert against `hostShell().path`):
  - `exec('echo "$0"', { modelShell: true })` prints the bash path, and
    `[[ -o posix ]]` is false (red today on macOS: `/bin/sh`);
  - `spawnBackground('echo "$0"')` prints the bash path (red);
  - `exec` without `modelShell` still prints `/bin/sh` (guard);
  - `shell: resolveShell(() => false)` with `modelShell` prints `/bin/sh`;
  - an inherited `BASH_ENV` pointing at a file that echoes a marker is not
    sourced; an explicit `options.env.BASH_ENV` is. Restore `process.env`.
    Mutation: remove the delete → red.
- `packages/tools/test/builtins.test.ts`: the `command` description contains
  `hostShell().path` (red); through `shellTool` and a real `HostExecution`,
  `echo "$0"` prints it in the foreground (red) and as a background job.
- `packages/cli/test/workflow-wiring.test.ts` (reuse its harness): a command step
  `echo "$0"` outputs the bash path. Mutation: drop the flag at `wiring.ts:1400`.
- `packages/agent/test/shell-prefix.test.ts`: every row of the repro table is
  **not** covered (red today), plus `$\<newline>(`, `printf -vname`,
  `((x))`, `declare`; still covered: `echo $HOME`, `echo ${HOME}`,
  `printf '%s' x`, `test -f x`, `git commit -m "a b"`. Mutate away each of D5
  steps 2–4 in turn → some case red.

Gate: narrow files per slice, then `bun run check` (lint baseline clean).

Unverified here, for Execution/Review: behaviour on a real Debian host and on
bash ≥ 4.4 (`@P`, array `-v`). Check: run the repro in a `debian` container.

## Execution

*— claude-sonnet-4-5, 2026-11-30*

**Load-bearing check first (holds).** `HostExecution` is still the only
`implements ExecutionEnvironment` (`packages/exec/src/host-execution.ts:301`),
built in `packages/cli/src/wiring.ts:955` (`env`) and wrapped by
`new BackgroundJobs(env)` (`:987`); `builtinTools` is registered in the same
function (`:983`) and the foreground/background paths are `ctx.env.exec` /
`ctx.jobs.start` as the plan states. Repro re-run before touching anything:
`exec` printed `/bin/sh` + `posix`, bash 3.2.57 present, and **all 7** repro rows
`covered=true`. So description-process = spawn-process, one resolution each.

**As built** (dependency order; every slice green in its own file before the next):

1. `packages/core/src/execution.ts:20` — `ExecOptions.modelShell?`, with the
   contract note that `spawnBackground` always uses the preferred shell.
2. `packages/exec/src/shell.ts` (new): `HostShell`, `POSIX_SH`, `resolveShell`,
   `hostShell` (cached, `statSync().isFile()` + `accessSync(X_OK)`, errors →
   false), `shellArgv` (bash → `--noprofile --norc -c`, sh → `-c`); exported from
   `src/index.ts` and as the `./shell` subpath (`packages/exec/package.json:9`).
3. `packages/exec/src/host-execution.ts` — `HostExecutionConfig.shell?` (test
   seam, `:98`); `spawnShell` picks `modelShell ? this.shell : POSIX_SH` (`:421`)
   and spawns `shellArgv(...)` (`:422`); `spawnBackground` passes
   `modelShell: true` (`:396`); `childEnv(options, shell)` drops an inherited
   `BASH_ENV` for a bash child before the explicit overlay (`:478`). Header comment in
   `process-group.ts:5-7` de-hardcoded.
4. `packages/tools` — dependency on `@tentacle/exec` (`package.json`, `bun.lock`),
   path mappings `@tentacle/exec` **and** `@tentacle/exec/shell`
   (`packages/tools/tsconfig.json`, root `tsconfig.json`); `builtins.ts:585`
   `shellCommandDescription()` feeds the `command` parameter's description and
   `:660` sets `modelShell: true` on the foreground options.
5. `packages/agent/src/shell-prefix.ts:120` — D5: join backslash-newline, scan
   substitutions on `joined` **and** on the quote-stripped `bare`, refuse
   `RISKY_EXPANSION_RE` (`$'`, `$[`, non-plain `${…}`), and refuse a simple
   command whose program is `[[`/`let`/`declare`/`typeset`/`((` or a `-v`-armed
   `printf`/`test`/`[`. Header comment updated.
6. `packages/cli/src/wiring.ts:1402` — the workflow `run` step's `env.exec` gets
   `modelShell: true`.
7. `changelog.d/shell-bash.fixed.md` — one bullet.

**Red before green** (each new assertion was shown failing first or by mutation):

| test | red shown by | result |
|---|---|---|
| exec: model shell = `hostShell().path`, non-POSIX, background | `spawnShell` mutated to `POSIX_SH` | 4 fail |
| exec: inherited `BASH_ENV` dropped | `delete base["BASH_ENV"]` removed | 1 fail (`sourced-marker`) |
| tools: description / `modelShell` flag / real `HostExecution` | old fixed string + flag removed | 3 fail |
| tools: background job through a real `BackgroundJobs` | `modelShell: true` dropped from `spawnBackground` (`host-execution.ts:396`) | 1 fail (`/bin/sh`) |
| cli: workflow `run` step shell | `modelShell: true` dropped at `wiring.ts:1402` | 1 fail (`/bin/sh`) |
| agent D5 | mutation of each step, below | see table |

D5 mutation results (each applied alone, file restored between):

- step 2 substitution scan removed → **1 fail** (backslash-newline case);
- step 3 `RISKY_EXPANSION_RE` removed → **3 fail** (both ANSI-C `$'…'` rows, `$[…]`);
- step 4 evaluating-builtin check removed → **1 fail** (the `[[`/`let`/`((`/… loop);
- step 2's **`bare` (quote-removal) scan removed alone → 0 fail.**

That last one is the one drift worth naming: for every case bash actually
evaluates, `$'…'` (step 3) is the vector, so the quote-stripped scan is
redundant with step 3 — removing *both* is what turns the quoting rows red. The
scan is kept because the plan requires it and it only ever tightens (nothing
becomes newly auto-approved), but Review may prefer to drop those three lines.

**Repro after** (`bun .tentacle/tmp/shell-bash/repro.ts`, macOS):
`exec(modelShell)` → `"/bin/bash\nbash-mode\n"`; all 7 matcher rows
`covered=false` (were `true`), including the three bash 3.2 really executed.

**Drift from the Implementation (and why):**

- `packages/tools/tsconfig.json` needed **both** `@tentacle/exec` and
  `@tentacle/exec/shell` (the plan named only the subpath); the test file imports
  `HostExecution` too, and the declaration-free self-reference would not resolve.
- The D5 tests could not be written in the doc's inline shape: **bun 1.4.3 fails
  to parse** certain literals in a file that also imports `shell-prefix.ts` —
  `` f(`… 'a[$'"(${X})0]" …`, ["[["]) `` reports `Expected "]" but found ")"` at
  the array literal, and a backtick inside a `test("…")` title followed by a
  template literal trips the same way. Worked around (not fixed) by building the
  fragment with one interpolation (`BOMB_HEAD`) and hoisting array literals into
  `const`s; reproduced minimally in `.tentacle/tmp/shell-bash/p12.ts` vs `p11.ts`.
- No change to the seam shape, the D2 scope, D3's ordering, or D4's wording.
- `packages/tools/tsconfig.json`/`packages/agent/tsconfig.json` standalone
  `tsc -p` runs report **pre-existing** errors (`@tentacle/protocol` unmapped;
  `a2a-map.ts`/`harness-a2a-registry.test.ts`); none touch this change.

**Gate:** narrow files only, per the executor brief — `bun test packages/exec/test
packages/tools/test/builtins.test.ts packages/agent/test/shell-prefix.test.ts
packages/cli/test/workflow-wiring.test.ts` → **210 pass, 0 fail**, plus `packages/agent/test/session-grants.test.ts`
(the matcher's second caller, `workload_shell` rules) → 17 pass;
`bunx biome check` on all 17 changed files → clean. Full `bun run check` is the
orchestrator's; no protocol change, so `protocol.json` is untouched.

**Unverified:** a real Debian host and bash ≥ 4.4 (`${x@P}`, array `printf -v`) —
this host is bash 3.2.57, where those two never executed the hidden command.
Verify with the repro in a `debian` container.

### Fix round 1

*— claude-sonnet-5-5 (per `PLAN_MODEL`; Claude Code agent), 2026-11-30*

**Finding 1 (matcher misses `read` & co.) — FIXED.** Repro first
(`.tentacle/tmp/shell-bash/readbomb.sh`, bash 3.2.57): `read a b <<< '$ (touch
PWNED-read)'; read "z[$a$b]" <<< hi` created `PWNED-read` (also `id` executed and
printed into the error text), and `commandCoveredByPrefixes(cmd, ["read"])` was
`true` — one prefix, no external data, exactly as Review said. `.…/probe1.ts`
showed the same `covered=true` for `read` (both forms), `unset`, `local`,
`mapfile`, `readarray`, `getopts`, `wait -p`.

Fix: `packages/agent/src/shell-prefix.ts` — new `SUBSCRIPT_ARG_PROGRAMS`
(`read`, `unset`, `local`, `mapfile`, `readarray`, `getopts`, `wait`); any
argument token containing `[` makes `evaluatesArguments` true. Subscript-scoped,
not whole-builtin: `read -r line`, `unset x`, `local x`, `wait` stay covered.
After: all 8 probe rows `covered=false`; the 4 "ordinary command" additions and
every pre-existing case still green. Failure-modes residual corrected (the
literal subscript is refused; only an entirely expansion-assembled NAME remains,
which does need two prefixes).

Verified on this host that ONLY `read` was live-exploitable: `unset`, `local`,
`export`, `readonly` accepted `z[$a$b]` without evaluating it and `mapfile` does
not exist on bash 3.2 (stderr, no marker file). The other five are refused on
principle (bash ≥ 4/5 unverified, as Review said), consistent with D5's
"nothing becomes newly auto-approved".

**Finding 2 (no test pins D5 step 2) — FIXED (both halves, no code dropped).**
Two new tests in `packages/agent/test/shell-prefix.test.ts`:

- the quote-stripped `bare` scan: `echo "a[$"(id)0]"` with prefix `echo` — the
  `$` outside the quotes, the `(` inside, so no raw-text rule sees it and no
  evaluating builtin is involved. It is a conservative refusal (bash keeps the
  word literal); the test says so.
- the backslash-newline join: `echo $\<newline>(x)` with prefixes `["echo",
  "(x)"]` — the raw split yields `echo $\` + `(x)`, and a subshell prefix
  (`(x)` is what `suggestShellPrefix("(x)")` returns) covers the tail; only the
  join makes `joined` contain `$(x)`. No contrivance in the code, only in the
  witness: the hole is real, the prefix is the cheapest one that reaches it.

**Mutations (§9, each applied alone to `shell-prefix.ts`, restored after —
`git diff` = the fix only):**

| mutated away | result |
|---|---|
| the new `SUBSCRIPT_ARG_PROGRAMS` return | **1 fail** — "a subscript variable NAME in a naming builtin is refused" |
| `\|\| SUBSTITUTION_RE.test(bare)` | **1 fail** — "a $() hidden by quote splitting is refused even where bash would not run it" |
| the `replace(/\\\n/g, "")` join | **1 fail** — "a line continuation is joined before the split…" |

Before the two new tests, the same three mutations were **green** on the file
(the join one was green until the `["echo","(x)"]` witness was added), which is
how the gap was confirmed rather than argued.

**Gate (narrow, per the executor brief):** `bun test packages/agent/test/shell-prefix.test.ts`
22 pass; `…/session-grants.test.ts packages/tui/test/permission-workload-shell.test.ts`
43 pass; `…/permission.test.ts …/harness-permissions.test.ts` 38 pass;
`bunx biome check --write` on the two changed files → clean. Full `bun run check`
is the orchestrator's.

**Files:** `packages/agent/src/shell-prefix.ts`,
`packages/agent/test/shell-prefix.test.ts`, this doc (D5 step 4 + residual).
No drift elsewhere; no protocol, wire, or persisted-format change.

### Fix round 2 — the gate's `extractPdf` bomb failure

The orchestrator's gate failed on `pdf-extract.test.ts` → "a decompression bomb is
killed at the memory budget, with process RSS bounded"
(`expect(peak - base).toBeLessThan(budget + 128 MiB)`). Unrelated to this task's
diff; the test was environment-sensitive. Two measured causes, both in the
fixture/test, no production change:

- `makeFlateBombPdf` built the 512 MiB inflated input one-shot, i.e. it handed
  the process a freed 512 MiB page pool *before* the measurement started. The
  worker's own output buffer then **reused** those pages, so the RSS lift the
  watchdog reads was masked (repro: 12 warm runs → 5 completed un-killed) — the
  `too-much-memory` half of the assertion was itself flaky, and the un-masked
  runs carried the whole lift, blowing the bound under load. Now deflated in
  1 MiB chunks through a `node:zlib` stream (no input buffer at all).
- The 5 ms sampler + the extractor's default 10 ms poll: the assertion is about
  the *overshoot* past the budget, so the test now asks for `memoryPollMs: 1`
  (the documented knob) — measured lift over 12 warm runs: 42–76 MiB at 1 ms
  vs 1–120 MiB (5 un-killed) at 10 ms; bound unchanged at `budget + 128 MiB`.

Non-vacuity (mutation): the same scenario with `memoryBudgetBytes: 512 MiB`
(the switch effectively off) lifts the RSS by 500 MiB → the bound fails.

**Gate (narrow):** `bun test packages/tools/test/pdf-extract.test.ts` 28 pass;
`bun test --parallel=4 packages/tools/test` 773 pass (×3) and `--parallel=8`
773 pass; `bunx biome check` on the two changed files clean;
`tsc -p packages/tools/tsconfig.json` clean for them (its
`@tentacle/protocol` path gap on `app-publish.test.ts` is pre-existing).

*— deepseek, 2026-11-30*

### Fix round 2 — Review round 2 (HIGH: env-assignment subscript, MEDIUM: test non-vacuity)

*— claude-sonnet-5-5 (per `PLAN_MODEL`), 2026-11-30*

**Finding 1 (HIGH: `[` invisible inside a `NAME=…` token) — FIXED.** Repro first
(`.tentacle/tmp/shell-bash/probe-r2.ts`): `commandCoveredByPrefixes('X=[ read a
<<< "$X"; read b c <<< \'$ (\'; read "z$a$b$c touch PWNED2)]" <<< hi', ["read"])`
was **true**, and `/bin/bash -c` on the same line created `PWNED2` on this
host — one prefix, no external data. Root cause: `evaluatesArguments` ran the
`[` check over `programTokens`, which drops every `NAME=…` token, so the `[` in
`X=[` never reached the scan.

Fix (`packages/agent/src/shell-prefix.ts:165,180-187`): the quote-stripped simple
command is now kept in `bare` and the `[` check runs over its RAW tokens, not the
program arguments. After: the probe prints `false`; `read -r line` / `unset x` /
`local x` / `wait` stay covered. Scope note: any `[` anywhere in a naming
builtin's simple command now asks (also `read x <<< "a[b"`), a conservative
tightening consistent with D5; no new auto-approval. Failure-modes residual
corrected (it claimed the residual needs two prefixes; `read` both writes and
consumes a name).

**Finding 2 (MEDIUM: test non-vacuity) — FIXED.** The subscript test's
per-program cases now use a `$`-free subscript (`"z[$a$b]"`) instead of `BOMB`
(which contains `$"(` and was refused by the `bare` scan whatever the program),
plus a second new test for the env-assignment form (`X=[ …` for `read`, `unset`,
`wait`).

**Mutations (§9, each applied alone to `shell-prefix.ts`, restored after —
`diff` against a saved copy empty):**

| mutated away | result |
|---|---|
| the raw-token `[` check (back to `tokens.slice(1)`) | **1 fail** — "a subscript hidden in an env-assignment token is refused" |
| each `SUBSCRIPT_ARG_PROGRAMS` member, one at a time | `wait`/`unset`/`read` **2 fail**, `getopts`/`mapfile`/`readarray`/`local` **1 fail** — every member now pinned |

Round-1's `bare`-scan and backslash-join mutations were re-confirmed closed by
the round-1 tests the reviewer already exercised.

**Gate (narrow, per the executor brief):** `bun test packages/agent/test/shell-prefix.test.ts`
23 pass · `session-grants` + `permission-workload-shell` + `permission` +
`harness-permissions` 59 pass · `bunx biome check --write` on the two changed
files clean. Full `bun run check` is the orchestrator's.

**Files:** `packages/agent/src/shell-prefix.ts`,
`packages/agent/test/shell-prefix.test.ts`, this doc (Failure-modes residual +
this entry). No drift; no protocol, wire or persisted-format change.

## Review

*— claude-opus-5-5, 2026-11-30* · **Verdict: REQUEST-CHANGES** (fresh context, adversarial)

**Gate (re-run):** `bun run test` 22267 pass · 5 skip · 0 fail (the diff adds no
skip); `bun run lint` clean; `bun run typecheck` clean; the 5 touched test files
95 pass. Tree byte-identical after mutations (`git status` empty).

**Holds:** D1–D4 match the code. `modelShell` is set only by the foreground shell
tool (`builtins.ts:660`), the workflow step (`wiring.ts:1402`) and forced in
`spawnBackground` (`host-execution.ts:396`); hooks/search/apiKeyCommand stay on
`POSIX_SH`. Inherited `BASH_ENV` is dropped only for bash, explicit overlay wins
(`host-execution.ts:475-480`). No §7 invariant touched (broker, pod gating, wire,
persistence unchanged); `tools → exec/shell` adds no FFI load.

**Mutation (§9):** RED on removing — the `BASH_ENV` delete, the wiring flag, the
tool flag, the background flag, `RISKY_EXPANSION_RE`, `evaluatesArguments`, the
`-v` check. **Survived (GREEN):** D5 step 2's `bare` scan
(`SUBSTITUTION_RE.test(bare)`, `shell-prefix.ts:133`) and the backslash-newline
join (`:129`) — every test case is also caught by `$'` or by the newline split, so
no test pins either; the plan required "mutate away each of steps 2–4 → red".

**Findings**

1. **MEDIUM — matcher misses `read` (and other variable-NAME builtins); the
   residual is mis-stated.** `shell-prefix.ts:62-66` refuses only
   `[[`/`let`/`declare`/`typeset`/`printf -v`/`test -v`. With the ONE prefix
   `read` approved, `read a b <<< '$ ('; read "z[$a$b id)]" <<< hi` is
   `commandCoveredByPrefixes → true` (no `$(` in the text: it is assembled from
   two plain `$a$b`), and bash runs `id` — verified on this host's bash 3.2
   (`PWNED-read`; `local` inside a function likewise). Under dash (Linux before
   this fix) `read` rejects the name, so this is newly auto-approved on Debian.
   It contradicts the Failure-modes residual ("needs two approved prefixes plus
   attacker-shaped data"): one prefix, no external data. Same class, unverified
   here (bash ≥ 4/5): `unset`, `mapfile`/`readarray`, `getopts`, `wait -p`,
   `local`. Fix: add them to `EVALUATING_PROGRAMS` (or refuse any argument token
   containing `[` for variable-name builtins) + a test; correct the residual.
2. **MEDIUM — test gap (§9):** no test is red without the `bare` scan or the
   join (above). Add a case only they catch, or drop step 2 as dead and say so.

**Executor behaviour:** faithful to the plan, honest "Unverified" note; the
residual analysis was too optimistic.

### Round 2

*— claude-opus-5-5, 2026-11-30* · **Verdict: REQUEST-CHANGES**

Reviewed `140a1575` (round-1 fix) and `6848163f` (pdf test gate fix: test-only,
`pdf-extract.test.ts` green). `bun run lint` and `bun run typecheck` clean;
`shell-prefix.test.ts` + `pdf-extract.test.ts` 50 pass. Tree byte-identical
after the mutations.

**Mutation:** RED: the `bare` scan (now pinned by `echo "a[$"(id)0]"`), the
backslash-newline join, the `SUBSCRIPT_ARG_PROGRAMS` `[` check. Round-1 finding 2
is **closed**.

**Findings**

1. **HIGH — round-1 finding 1 is only partly fixed: `[` can come from an
   env-assignment token.** `evaluatesArguments` checks `programTokens(…)`
   (`shell-prefix.ts:80-81`), which DROPS every `NAME=…` token, so a `[` placed
   in a prefix assignment is invisible. With only `read` approved,
   `X=[ read a <<< "$X"; read b c <<< '$ ('; read "z$a$b$c touch PWNED2)]" <<< hi`
   → `commandCoveredByPrefixes → true`, and `/bin/bash` creates `PWNED2`
   (verified here). One prefix, no outside data: the same class round 1
   reported. Fix: run the `[` check on the raw simple command (quotes removed),
   not on `programTokens`, for `SUBSCRIPT_ARG_PROGRAMS`; add this case.
2. **MEDIUM — test non-vacuity (§9):** in the new subscript test every case but
   the first uses `BOMB`, which contains `$"(` and is refused by the `bare` scan
   whatever the program. Removing `"wait"` or `"getopts"` from
   `SUBSCRIPT_ARG_PROGRAMS` stays GREEN. Use a `$`-free subscript (`"z[$a$b]"`)
   per program so each set member is pinned.

### Round 3

*— claude-opus-5-5, 2026-11-30* · **Verdict: REQUEST-CHANGES** (one MEDIUM, small fix)

Reviewed `fe9c9e15`. `bun run lint` and `bun run typecheck` are clean.
`shell-prefix.test.ts` and `session-grants.test.ts` pass (40). After the
mutations the tree is byte-identical.

**Round-2 findings: both closed.**
- The `[` check now scans the whole simple command after quote removal
  (`shell-prefix.ts:180-187`). The round-2 exploit is refused.
- Mutation: going back to `tokens.slice(1)` makes a test fail.
- Removing any one of `read`, `unset`, `local`, `mapfile`, `readarray`, `getopts`
  or `wait` from `SUBSCRIPT_ARG_PROGRAMS` makes a test fail. Each one is now pinned.

**Findings**

1. **MEDIUM — `mapfile`/`readarray -C` runs a callback string, and the matcher
   still approves it.** `mapfile -C 'touch PWNED3' -c 1 x <<< hi` is
   `commandCoveredByPrefixes → true` when `mapfile` is approved, and the same
   holds for `readarray`.
   - Bash ≥ 4 evaluates the `-C` string as a command every `-c` lines (bash
     manual, `mapfile`). It needs no `[`, no `$(` and no outside data.
   - Dash has no `mapfile`, so on Debian this is newly auto-approved.
   - Not executed here: this host has bash 3.2, which has no `mapfile`, and
     running a `docker run bash:5` check was not approved.
   - Fix: refuse `mapfile`/`readarray` when any token starts with `-C`, or move
     them to `EVALUATING_PROGRAMS`. Add a test.

Regressions on the diff: none found. A `[` that reaches a command from an earlier
command needs a second approved prefix (`cd`, `[`) or files already on disk. That
is the documented residual.

### Round 4

*— claude-opus-5-5, 2026-11-30* · **Verdict: PASS**

Reviewed `8508dbbb` (scope: the round-3 finding only).

- **Closed.** `mapfile` and `readarray` are now in `EVALUATING_PROGRAMS`
  (`shell-prefix.ts:63`), so they are refused with any arguments. A repro in
  `.tentacle/tmp/shell-bash-r4/` checked these spellings. With the matching
  prefix approved, every one is refused: `sudo mapfile`, `X=1 readarray`,
  `'mapfile'`, `"readarray"`, `ma""pfile`, `\mapfile`, `echo a; mapfile …`,
  `mapfile -tC '…' -c1 x`.
- **Mutation.** Removing the two names from the set makes 1 test fail ("the
  evaluating builtins are refused even without any substitution"). Restoring
  them gives 23/23 pass, and the tree is clean.
- `bun run lint` (0 issues) and `bun run typecheck` are clean.
- **Residual (LOW, not caused by this fix).** `builtin mapfile -C …` and
  `command mapfile -C …` are approved, but only when the user has approved the
  bare `builtin` / `command` prefix. Such a prefix is a full bypass anyway:
  `command rm -rf x` is approved the same way. One change does newly expose
  something on Debian: `builtin <x>` fails in dash but runs in bash. Possible
  follow-up: treat wrapper programs (`builtin`, `command`) as transparent, or
  refuse them, in `programTokens`.
