# fix/shell-inner-timeout — Warn when a command's own `timeout N` outlasts the call's limit

> **Status:** implementation (APPROVED, see Orchestrator decisions)
> **Branch:** `fix/shell-inner-timeout`
> **Size:** S · **Blast:** contained · **Suited:** a weaker model executes; standard in-context Review
> **Changelog:** `changelog.d/shell-inner-timeout.fixed.md` (one bullet: the shell result now explains a kill caused by the call's limit being shorter than the command's own `timeout`)

## Context

*— claude-sonnet-5-5, 2026-12-09*

Owner 2026-12-08, follow-up of `docs/feat/shell-wait-and-usage.md` B2. A command's own `timeout N …` is good hygiene and stays allowed (no «make a job» nudge: a job is for a process that keeps running). But when N ≥ the shell call's limit, the tool kills the command first and the model only sees «killed — timed out after 120s … or was interrupted» (`packages/tools/src/builtins.ts:679-680`) without knowing its own `timeout` was the cause. Seen live: `timeout 160 chrome --headless …` under the default limit.

**Repro (static, no code needed):** `shell({command: "timeout 160 sleep 200"})` with the default limit → `exit=124` + the generic killed note, no mention of the inner `timeout`. Executor re-runs it as the red unit test below.

## Implementation

*— claude-sonnet-5-5, 2026-12-09*

### Load-bearing assumption

The only place the kill is reported is the foreground branch of `shellTool.execute`, which knows both the command and the effective limit: `const timeoutMs = (input.timeout ?? DEFAULT_SHELL_TIMEOUT_S) * 1000` (`builtins.ts:654`), `killed = result.exitCode === KILLED_EXIT_CODE` (`:678`), note built at `:679-681`. So the warning needs no new plumbing: a pure `(command, limitS)` function plus one append at `:679`. Background jobs have no call limit (`builtins.ts:630-653` returns before `:654`), so they are untouched.

### Preconditions

- Same statement/separator rules as the sleep guard: zero-width lookbehind on `^`, `;`, `&&`, `||`, newline; lone `&` is not a separator (`sleep-guard.ts:33-34`).
- Pure module, tool only renders (`sleep-guard.ts:17`, AGENTS §7 «logic in pure modules»). UX, not security: `sh -c 'timeout 160 …'` slips through and that is fine (as `sleep-guard.ts:18`). No §7 trust rule is touched; no protocol, persistence or terminal-IO change.
- Exit code 124 is also what GNU `timeout` returns when ITS limit fires, but with N ≥ limit the inner one cannot fire before the tool's, so `killed` + N ≥ limit unambiguously means the tool's limit did it.

### Design

New `packages/tools/src/timeout-guard.ts`:

```ts
export function innerTimeoutSeconds(command: string): number  // largest literal N (in s) of any standalone `timeout` statement; 0 if none
export function innerTimeoutWarning(command: string, limitS: number): string | undefined
```

- Matches a statement starting with `timeout`, optional flags (`--foreground`, `--preserve-status`, `-k DUR`, `-s SIG`), a literal duration `N[s|m|h|d]` (decimals allowed, bare = seconds, `0` = no timeout → ignored), then at least one command word (`[^\s;&|]`). `timeout $T …`, `echo timeout 160`, `docker run … timeout 160` (not at statement start) do not match.
- Several statements: take the MAX N (each is killed separately; a sum is out of scope).
- Warning when `N >= limitS`: ``[warning: your `timeout 160` is longer than this call's limit (120 s) — set the tool's `timeout` to ≥ 170]`` where the suggestion is `ceil(N) + 10`. The quoted text echoes the model's own token (`timeout ${match}`), and unit is normalised to seconds only in the number after `≥`.

#### Orchestrator decisions (all recommended options taken; none weakens a §7 rule)

1. **Warning, never a refusal; no job nudge** — as the owner stated.
2. **Shown only when the call was killed** (`exitCode === 124`), appended to the existing killed note, `isError` unchanged. Rationale: a pre-emptive warning on a command that finished fast is noise; the killed case is the one the model cannot explain. (Alternative «always» rejected.)
3. **Threshold N ≥ limit**, suggestion `ceil(N)+10` s (matches the owner's 160 → 170).
4. **Flags tolerated** (`-k`, `-s`, `--foreground`, `--preserve-status`) so `timeout -k 5 160 cmd` is caught; anything fancier is debt.
5. **Regex duplicated, not shared** with `sleep-guard.ts` (two ~1-line separator groups; sharing would couple two small modules).

### Files

1. `packages/tools/src/timeout-guard.ts` (new).
2. `packages/tools/src/builtins.ts`: import; at `:679-681` compute `const limitS = input.timeout ?? DEFAULT_SHELL_TIMEOUT_S` once, and when `killed` append `innerTimeoutWarning(input.command, limitS)` (own line) to `note`.
3. `packages/tools/test/timeout-guard.test.ts` (new).
4. `changelog.d/shell-inner-timeout.fixed.md`.

### Failure modes

- Non-literal / unparsable duration (`$T`, `1e3`) → no match, no warning, generic note as today.
- `timeout 0 cmd` → ignored. Huge N → still a warning; `ceil(N)+10` stays a finite number.
- Command not killed (finished, or killed by the user's interrupt with N < limit) → no warning (decision 2). User abort with N ≥ limit also shows it: harmless, the advice stays true.
- Empty command / several statements / CRLF-less newlines → handled by the separator rules; regex is linear (no nested quantifier on the same class), so no ReDoS.
- Background (`run_in_background`) and `shell_output` paths: untouched.

### Tests

`packages/tools/test/timeout-guard.test.ts`, red first (module absent ⇒ assert on behaviour once a stub returns `0`/`undefined`, so the failure is the assertion, not an import error):

- `innerTimeoutSeconds`: `timeout 160 chrome --headless` → 160; `timeout 3m x` → 180; `timeout 1.5h x` → 5400; `cd a && timeout 90 b; timeout 200 c` → 200; `timeout -k 5 160 x` → 160; `timeout --foreground 160 x` → 160.
- Not matched (→ 0): `echo timeout 160`, `docker run i timeout 160 x`, `timeout $T x`, `timeout 160` (no command), `timeout 0 x`, `timeout abc x`, `mytimeout 160 x`.
- `innerTimeoutWarning("timeout 160 x", 120)` contains `timeout 160`, `120 s`, `≥ 170`; `("timeout 120 x", 120)` warns (boundary); `("timeout 119 x", 120)` → `undefined`; `("timeout 3m x", 120)` → warns, `≥ 190`.
- Integration through `shellTool` with a fake `ExecutionEnvironment` (as `sleep-guard.test.ts` does): exit 124 + `timeout 160 x` + default limit → content has the warning after the killed note and `isError` true; same command with exit 0 → no warning; exit 124 with `timeout 60 x` → no warning; explicit `timeout: 300` with `timeout 160 x` and exit 124 → no warning.
- Non-vacuity by mutation: change `>=` to `>` ⇒ the boundary test fails; drop the append in `builtins.ts` ⇒ the integration test fails; revert.
- Gate: `bun test packages/tools/test/timeout-guard.test.ts` while iterating, then `bun run check`.

## Execution

*— claude-sonnet-5-5, 2026-12-09*

- Load-bearing check re-run: `builtins.ts` foreground branch (`timeoutMs` at `:654`, `killed` at `:678`, note at `:679`) matches the plan; background returns earlier. Holds.
- Red: stub `timeout-guard.ts` returning `0`/`undefined` + the test file → 13 fail on assertions, 12 pass (the negative cases).
- Green: real `timeout-guard.ts`; `builtins.ts` imports it, computes `limitS` once, and appends `innerTimeoutWarning` on its own line only when `killed`. Fragment `changelog.d/shell-inner-timeout.fixed.md`. `timeout-guard.test.ts` + `sleep-guard.test.ts`: 43 pass, 0 fail; biome clean on `packages/tools`.
- Mutations: `<` → `<=` in the warning threshold ⇒ boundary test fails; dropping the append in `builtins.ts` ⇒ the integration test fails; both reverted, 25 pass.
- Drift: none. Added extra cases (`--preserve-status -s KILL`, newline separator, `1e3`, empty command, huge N). `tsc -p packages/tools` alone cannot resolve `@tentacle/protocol` (pre-existing, per-package); the whole-repo typecheck is left to the gate.

## Review

*— claude-sonnet-5-5, 2026-12-09*

Signature note: the spawn prompt asked for `claude-opus-5-5`, but the model that ran this review identifies as `claude-sonnet-5-5`. This is the same model that signed the plan, so blind spots may be shared (fresh context only).

**Verdict: PASS** — no HIGH or MEDIUM finding in the diff. Privacy: no owner IP, user, host or key path in the diff.

**Gate:** `bun run check` green: 25967 pass, 24 skip, 0 fail (25991 tests, 1797 files). Touched + sleep-guard files: 43 pass.

**Mutations (reverted):** threshold `<`→`<=` ⇒ boundary test fails; append dropped ⇒ integration test fails; max→min ⇒ multi-statement test fails. Making the `killed ?` guard always true stays green: it is redundant, `note` is already gated on `killed`.

**Premises:** foreground-only report site TRUE; separators as `sleep-guard.ts:33-34` TRUE; line 28 («`killed` + N ≥ limit unambiguously means the tool's limit») FALSE with several statements (LOW 1).

**Attacks:** real `HostExecution` e2e → warning appears; ReDoS inputs → 1 ms; heredoc body and `a && b` → LOW 1/2; §7: pure module, no protocol, persistence, broker or terminal path touched.

**LOW (not blocking):**
1. `timeout-guard.ts:58`: in `timeout 10 a && timeout 200 b`, `a`'s own 124 yields the warning for `b`, though the call's limit never fired (the generic note was already wrong there).
2. `timeout-guard.ts:29`: heredoc or quoted lines count as statements; `--kill-after=5`, `--signal=…` are missed (declared debt). `:61` says «longer» when N equals the limit.

**Pre-existing, outside this diff (worth its own task):** `packages/exec/src/host-execution.ts:410-416`: the call's limit does not stop an inner `timeout` in a compound command. With limit 1 s, `cd . && timeout 5 sleep 9; true` returned after 5045 ms (control with plain `sleep 5`: 1008 ms). Likely cause, not verified: `timeout` moves to its own process group. In that shape the note's «timed out after Ns» arrives late.
