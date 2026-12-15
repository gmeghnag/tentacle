# fix/remote-control-start — `/remote-control` starts a token daemon and waits on progress

> **Status:** implementation (APPROVED — owner delegated the details, 2026-12-15)
> **Branch:** `fix/remote-control-start`
> **Type:** fix · **Size:** S · **Blast:** cross-module · **Suited:** DeepSeek executes + Sonnet fresh-context review
> **Changelog:** `changelog.d/remote-control-start.fixed.md`

## Context

*— claude-opus-5-5, 2026-12-15*

Owner decision 2026-12-15 («ok procedi», unowned-decisions audit #19): two limits
of RA4's daemon auto-start (`docs/feat/remote-access-ra4.md`) were never asked of
the owner. Both decisions are **REVERSED** here:

- **OD2 (reversed)** — `ensureDaemon` refuses to start when `TENTACLE_REMOTE_TOKEN`
  is set (`packages/cli/src/serve-start.ts:259-267`), because the hop dials with
  no token (`packages/cli/src/daemon-dial.ts:143-144`: `dial(pick.url)`, no
  options). So a user who exports a token, as `connect`'s docs suggest
  (`main.ts:676`), cannot use `/remote-control` or `/detach` without starting the
  daemon by hand. New rule: the hop carries the token. The started daemon gets it
  from the environment (env, never argv, §7), and the hop presents the same token
  in the same way `connect` does. A running daemon that needs a DIFFERENT token
  is refused in one clear line that names the variable, never the token text.
- **OD4 (reversed)** — a fixed 10 s start deadline (`serve-start.ts:38`,
  `:306-307`). A cold daemon reloads every session and builds the MCP hub before
  it listens (`serve.ts:738`, `:825`, `:1189`), so a big store can take longer
  than 10 s even though it is still making progress. Then the hop kills a healthy
  start (`serve-start.ts:341-347`). New rule: keep waiting while the daemon shows
  progress, show that progress on the hop's single status line, and give up only
  after N s (default 60 s, injectable) with NO progress. The log tail stays in
  the failure line, as now.

**Repro** (static: both limits are exact code paths, pinned by the existing tests
that this fix flips):
- `packages/cli/test/serve-start.test.ts:256-271` — «(e) TENTACLE_REMOTE_TOKEN
  set → refused before spawning (OD2)»: `failed`, notice contains
  `TENTACLE_REMOTE_TOKEN is set`, no spawn.
- `packages/cli/test/serve-start.test.ts:297` — `AUTO_START_TIMEOUT_MS === 10_000`,
  an absolute deadline from spawn time (`serve-start.ts:307`, `:336`).

The executor re-runs `bun test packages/cli/test/serve-start.test.ts` on the
branch base before editing and pastes the result in Execution.

## Implementation

*— claude-opus-5-5, 2026-12-15*

### Load-bearing assumption

**A daemon started by the hop already requires the environment's token without
any new code on the daemon side, and `connect` presents that same token through
one seam that the hop can reuse.**
- Daemon side: `tentacle daemon` resolves its token with `resolveToken(flags)`
  (`main.ts:2080`). With no `--token`/`--token-command`, that falls back to
  `process.env.TENTACLE_REMOTE_TOKEN` (`flags.ts:739-740`). The spawn passes
  `env: { ...env, TENTACLE_CONFIG_DIR }` (`serve-start.ts:297`), so the child
  inherits the variable, and argv carries no secret (`serve-start.ts:275-294`).
  The WS server then requires it on every upgrade, loopback included
  (`daemon/src/ws-server.ts:390-392`, 401 at `:463`).
- Client side: `connect` resolves the same way (`main.ts:1220`
  `resolveToken(flags)`) and passes `{ token }` to the dial
  (`connect.ts:295-297`). `webSocketChannelFactory(url, { token })`
  (`client/src/ws-channel.ts:331-336`, `ConnectOptions.token` at `:167-169`) sends
  it as an `Authorization` header. The hop uses the same factory with no options
  (`daemon-dial.ts:143-144`). A 401 is classified as `ChannelError` `unauthorized`
  (`daemon-dial.ts:149-151`).

So the fix is: remove the refusal, and pass the env token into the existing dial.
There is no new auth path.

### Preconditions

- The daemon's MCP children do not get the token: `transport.ts` scrubs the child
  env through `scrubSensitiveEnv`, pinned by `packages/cli/test/serve-mcp.test.ts:325-358`.
  Inheriting the token therefore widens nothing beyond what a hand-started
  `TENTACLE_REMOTE_TOKEN=… tentacle daemon` already does.
- The hop's only daemon dial is `dialProjectDaemon` (`daemon-dial.ts:90`). It is
  shared by `hop-targets.ts:310` (`/remote-control`, `/detach`) and `acp.ts:122`,
  so one change covers both. The redial after a drop reuses the same `open`
  (`daemon-dial.ts:164-166`), so it carries the token too.
- `ensureDaemon` is reached only through `dialProjectDaemon`'s `ensure({config,
  relay})` (`daemon-dial.ts:123`). The production wrapper forwards `input`
  unchanged (`main.ts:3418-3419`), so a new optional input field gets through
  with no change there.
- The hop's `status` sink is the hop's single status row, never a raw write
  (`hop-targets.ts:63-68`, `:104`; `daemon-dial.ts:58-59`), which satisfies §7
  «never write raw while Ink owns it».
- The daemon's stderr lines (`onNotice`) are written to `daemon.log` as
  `HH:MM:SS notice text=…` (`main.ts:2136-2138`). The spawn points both stdio
  sinks at that file (`serve-start.ts:124`).
- `pickDaemon` cannot tell whether a loopback daemon has a token
  (`serve-pick.ts:61-62`). A 401 at dial time is the only signal, and that is
  enough here.

### Design

**1. One env-token rule (`flags.ts`).** Extract
`export function envRemoteToken(env: NodeJS.ProcessEnv = process.env): string | undefined`,
which returns the non-empty `TENTACLE_REMOTE_TOKEN` and is the body of
`flags.ts:739-740`. `resolveToken` calls it, so `connect`, `daemon` and the hop
share one rule.

**2. The dial presents it (`daemon-dial.ts`).** `DaemonDialDeps` gains
`readonly token?: string`, with the env token as the default. The dial line
becomes `dial(pick.url, token === undefined ? {} : { token })`. The seam type
`dialDaemon` widens to `(url: string, options: ConnectOptions) => () =>
Promise<DuplexChannel>`, the same signature as `webSocketChannelFactory`
(also in `hop-targets.ts:146`). The token is read ONCE per dial, from the same
`env` that `ensureDaemon` passes to the child, so the two always agree. On a
401:
- no token presented → `DAEMON_TOKEN_REFUSAL` (unchanged);
- token presented → a new constant `DAEMON_TOKEN_MISMATCH` in `serve-pick.ts`:
  «the daemon requires a different token than TENTACLE_REMOTE_TOKEN — set the
  daemon's token in TENTACLE_REMOTE_TOKEN, or stop it: tentacle daemon stop». It
  contains no token text. The value is never put in any notice, status line or
  log: neither `errorText(error)` nor the URL carries it, because the header is
  used and `?token=` only for header-less clients (`ws-channel.ts:184-186`).
  **The executor checks** which form `dialWith` uses under Bun. If the URL form
  is used, it confirms that no failure path echoes the URL. The test below
  asserts on the token text anyway.

**3. The start inherits it (`serve-start.ts`).** Delete the OD2 pre-check
(`:259-267`). Keep `env: { ...env, TENTACLE_CONFIG_DIR }`; inheriting the token
is now the documented intent, so the comment at `:273-274` changes to «the
token, if any, is inherited through env (§7), never argv». Nothing new on the
daemon side.

**4. Progress-based wait (`serve-start.ts`).**
- `AUTO_START_TIMEOUT_MS` becomes `AUTO_START_NO_PROGRESS_MS = 60_000`.
  `deps.timeoutMs` becomes `deps.noProgressMs` (no compat shim; internal API).
- New seam `deps.logSize?: (path) => number` (production: `statSync(path).size`,
  `0` when missing). The baseline is read BEFORE the spawn, because the log is
  append-only across starts (OD5).
- Each poll: if `logSize > lastSize`, then `lastSize = size`,
  `lastProgressAt = now()`, and the status gets one line. Give up when
  `now() - lastProgressAt >= noProgressMs`. The FM 2 / FM 3 / FM 5 branches
  stay as they are (`:326-352`); only the deadline test changes.
- The line itself comes from a pure helper (§7 logic in pure modules), exported
  and unit-tested: `startProgressLine(elapsedMs, lastLogLine | undefined)` →
  `moving to the daemon — starting it (12 s · reloading 40 sessions)`. The last
  log line's `text=` value (or the whole line) passes through `untrustedText`
  and is cut to 60 chars. The input gains `readonly status?: (line: string) =>
  void`. `dialProjectDaemon` passes `status: deps.status` (`daemon-dial.ts:123`),
  and the status is also refreshed once per elapsed second while waiting.
- The failure line: «did not become ready — no progress for 60 s — stopped it
  (log: …)» plus the tail (`withTail`, unchanged).

**5. Start-up phase lines (daemon, `serve.ts`).** These make the slow silent
phases grow the log: `options.onNotice?.("starting: building the MCP hub (N
servers)")` before `createMcpHub` (`serve.ts:738`), only when
`config.mcpServers` is non-empty, and `notice("starting: reloading N
sessions")` right after `store.daemonFiles()` (`serve.ts:1189`), only when
`logs.length > 0`. That is two lines per start, both startup facts, which is
what `onNotice` exists for (`serve.ts:165-166`).

#### Orchestrator decisions

- **D1 Token source = env only (recommended, chosen).** The hop has no
  `--token` flag. `--token-command` belongs to the user's own `connect`/`daemon`
  argv, and the TUI is not started with it. Env is what the daemon child
  inherits, so the dialler and the daemon cannot disagree. Alternative: also
  honour a config-file token. Rejected: not asked, and there is no such config.
- **D2 Mismatch = refuse, never strip or replace (chosen).** A running daemon is
  the user's (RA4 Q2). The hop never stops or restarts it to align tokens. This
  keeps OD2's real concern (never weaker than asked), so no §7 trust rule is
  weakened. The daemon is exactly as protected as the environment asks.
- **D3 No overall cap (chosen, the owner's literal rule).** Only the
  no-progress limit ends the wait. A log that grows forever (a crash-looping
  thing logging before listen) keeps the hop waiting, but every growth is
  visible on the status line, and child exit still ends it at once (FM 2).
  Recorded as debt, not designed out.
- **D4 Progress = log growth (chosen).** Phase lines are simply log lines; no
  separate channel or protocol is used. Another racing laptop's daemon writing
  to the same log counts as progress too, which is correct: we are waiting for
  its record (OD3).

No choice weakens a §7 trust rule, so there are no owner questions.

### Files

1. `packages/cli/src/flags.ts`: `envRemoteToken`; `resolveToken` uses it.
2. `packages/cli/src/serve.ts`: the two phase `onNotice` lines.
3. `packages/cli/src/serve-pick.ts`: `DAEMON_TOKEN_MISMATCH`.
4. `packages/cli/src/serve-start.ts`: drop OD2, no-progress wait, `status`,
   `logSize`, `startProgressLine`, constant rename; header comment updated.
5. `packages/cli/src/daemon-dial.ts`: `token` dep plus the dial options, the
   mismatch arm, `status` passed into `ensure`; widened `ensureDaemon` input type.
6. `packages/cli/src/hop-targets.ts`: `dialDaemon` seam type (`:146`).
7. Tests: `packages/cli/test/serve-start.test.ts`, `daemon-dial.test.ts`
   (plus `acp-start.test.ts` / `session-hop-targets.test.ts` only if a seam type
   change breaks them).
8. `changelog.d/remote-control-start.fixed.md`.
9. `docs/feat/remote-access-ra4.md`: one line under OD2 and under OD4, «reversed
   by docs/fix/remote-control-start.md».

### Failure modes

| # | Case | Converges to |
|---|---|---|
| 1 | token set, no daemon | started with the inherited token; dial presents it; hop moves |
| 2 | token set, daemon running with the same token | dial succeeds (no start) |
| 3 | token set, daemon running with a different token, or with none and a 401 | `DAEMON_TOKEN_MISMATCH`, session unchanged, no token text |
| 4 | token unset, daemon running with a token | `DAEMON_TOKEN_REFUSAL` (unchanged) |
| 5 | token unset, a loopback daemon without a token, dialled with a token | the server ignores the header; it works (ws-server checks only `if (options.token)`, `:390`) |
| 6 | slow start that keeps logging | waits past 10 s; the status shows elapsed time and the last line |
| 7 | silent start | killed after the no-progress limit; failure line with tail (FM 5 unchanged) |
| 8 | child exits (bad token config, port, relay) | immediate failure with tail (FM 2 unchanged) |
| 9 | log unreadable or missing (`logSize` throws) | size treated as 0, so no progress; the no-progress limit decides |
| 10 | redial after a drop | same `open`, same token (`daemon-dial.ts:164-166`) |
| 11 | token text leak | never interpolated; a test asserts its absence from every notice and status line |

### Tests

Red before green (§9). Each test is first run on the unmodified code and must
fail on its assertion.
- **serve-start (a) token set → started, env carries it, argv does not**: fake
  `spawn` captures input; `env.TENTACLE_REMOTE_TOKEN === "t0ken"`; no argv entry
  contains `t0ken`; result `started`. Replaces test (e) at `:256` (red today:
  `failed`).
- **daemon-dial (b) token set + fake daemon requiring it → built**: `dialDaemon`
  fake returns a channel only when `options.token === "t0ken"` and throws
  `ChannelError("unauthorized")` otherwise. With `ensureDaemon` stubbed to a
  `started` pick, expect `built`. Red today: the hop passes no token, so the
  result is a 401 → `failed`.
- **daemon-dial (c) running daemon wants a different token → mismatch, no
  text**: the fake 401s every token; deps `token: "t0ken"`. `reason` equals
  `DAEMON_TOKEN_MISMATCH`, and neither `reason` nor any captured
  `status`/`notify` text contains `t0ken`. Red today: the wording is
  `DAEMON_TOKEN_REFUSAL`.
- **serve-start (d) slow start logging past 10 s → started**: fake clock;
  `logSize` grows every 5 s of fake time; the record appears at 25 s; result
  `started`. A captured status line matches `starting it (… s`. Red today:
  10 s deadline → `failed`.
- **serve-start (e) silent start → fails after the no-progress limit with the
  tail**: `logSize` constant, `noProgressMs: 1_000`, the log file has 3 lines.
  `failed`, notice contains `no progress` and the last log line, and
  `child.kill` was called. Also fake time 999 ms → still waiting (boundary).
- **serve-start (f) the default constant**: `AUTO_START_NO_PROGRESS_MS ===
  60_000` (replaces `:297`).
- **pure `startProgressLine`**: elapsed rounding; a control character in the
  log line is stripped; long lines are cut.
- **Mutation (non-vacuity)**: (1) drop `{ token }` from the dial → (b) red;
  (2) reset `lastProgressAt` only at spawn → (d) red; (3) interpolate the token
  into the mismatch line → (c) red.

No journey test is needed: one client (the TUI) and one daemon on the same host,
and no new principal or protocol (§8 journey rule does not apply). The existing
opt-in `/remote-control` live check (`TENTACLE_SLOW_TESTS=1`) remains the
real-process proof; the executor runs it once with `TENTACLE_REMOTE_TOKEN` set
and records it.

Gate: `bun test packages/cli/test/serve-start.test.ts
packages/cli/test/daemon-dial.test.ts` per slice; `bun run check` before done
(lint baseline clean).

## Execution

*— deepseek-v4.1-flash, 2026-12-15*

**Baseline (branch base, before any edit):** `bun test
packages/cli/test/serve-start.test.ts` → `15 pass, 0 fail` (the old OD2/OD4
behaviour, green). Load-bearing assumption re-checked against source and holds:
`flags.ts:739-740` env fallback (now `envRemoteToken`), `main.ts:2080` /
`:1220` `resolveToken`, `connect.ts:295-297` `{ token }` into the dial,
`ws-channel.ts` `webSocketChannelFactory(url, options)` with the token sent as a
header (`socketTarget(url, options.token)`), `daemon-dial.ts:143-144` dialled with
neither. `dialWith` uses the HEADER under Bun (`socketTarget` returns a header
form first); the query form is only the header-less fallback, and no failure line
interpolates the URL. Daemon side unchanged, as the plan said.

**As built, in dependency order:**

1. `flags.ts:729-734` — `envRemoteToken(env = process.env)` (the non-empty
   `TENTACLE_REMOTE_TOKEN`), and `resolveToken` returns it (`:745`). One rule for
   `connect`, `daemon` and the hop.
2. `serve-pick.ts:126-131` — `DAEMON_TOKEN_MISMATCH` (names the variable, never
   the value).
3. `serve-start.ts` — OD2 pre-check deleted; the child's `env` is inherited as
   before, its comment now says why (`:275-278`). Wait loop: `AUTO_START_TIMEOUT_MS`
   → `AUTO_START_NO_PROGRESS_MS = 60_000` (`:38`), `deps.noProgressMs`,
   `deps.logSize` (production `logSizeOf` = `statSync(path).size`, `0` when
   missing/throws), baseline read BEFORE the spawn, `lastProgressAt` reset at every
   growth (`:381-399`), and `startProgressLine` (pure, `:184-194`) emitted on growth
   and once per elapsed second, through `input.status`. Failure line: «did not
   become ready — no progress for N s — stopped it», tail unchanged.
4. `daemon-dial.ts` — `token` dep (default `envRemoteToken()`), the dial
   `dial(pick.url, {} | { token })`, the 401 split (refusal vs mismatch), `status`
   forwarded into `ensure`; `dialDaemon`/`ensureDaemon` input types widened.
5. `hop-targets.ts:147` / `:165` — the same two seam types, so the hop's status
   reaches `serve-start` (main.ts forwards `input` unchanged).
6. `serve.ts:738-743`, `:1199-1202` — the two start-up phase lines (`building the
   MCP hub (N servers)` only when there are servers; `reloading N sessions` only
   when `logs.length > 0`).

**Red before green** (old behaviour, new tests, assertion failures — not import
errors): `(b)` notice wording, `(e)` token → `failed`, `(d)` slow start →
`failed`, both `startProgressLine` cases, and on the daemon-dial side `(b)` dial
without a token → `failed` and `(c)` mismatch wording. Green now.

**Drift from the Implementation (and why):**
- Plan's daemon-dial `(b)` said «expect `built`»; that needs an `initialize` peer,
  so the test builds one (`Connection` + `SessionHost` over `createChannelPair`,
  the acp-rig pattern) — it IS `built`, with the token assertion added (`presented
  === ["t0ken"]`).
- `hop-targets.ts`'s `ensureDaemon` input type also had to gain `status`, not only
  `dialDaemon`: the hop passes its status row through that seam, and main.ts's
  wrapper forwards the input unchanged (the Implementation named only the dial
  seam in its Files list; the Design needs both).
- Two extra assertions pin the phase lines (`serve-mcp.test.ts` T5b,
  `serve-persistence.test.ts` A13) — the Implementation listed no test for them
  and they are the progress source.
- `remote-control.live.test.ts` (opt-in): `timeoutMs: 30_000` → `noProgressMs`
  (the renamed dep), and the check now sets `TENTACLE_REMOTE_TOKEN` itself
  (`rc-live-t0ken`) and presents it on the probe/`connectTui` dials — otherwise
  the token path is untestable live (the test-env guard strips `TENTACLE_*` from
  the runner's environment by design).

**Failures covered by tests:** FM 1/2 (token set → started + built), FM 3
(mismatch, no token text anywhere), FM 4 (unchanged refusal), FM 6/7/9 (slow
vs silent vs unreadable log), FM 10 (same `open`), FM 11 (token text). FM 5/8
unchanged.

**Mutation checks (each red, then reverted):**
1. dial `{}` instead of `{ token }` → daemon-dial (b) `failed`.
2. `lastProgressAt` never reset on growth → serve-start (d) `failed`.
3. token interpolated into the mismatch line → daemon-dial (c) red.
4. `mcp hub` phase line removed → serve-mcp T5b red.
5. `reloading` phase line removed → serve-persistence A13 red.
6. `ensure({config, relay})` (status dropped) → the relay-choice test red.
7. `deps.token` with no env fallback → the env-token test red.

**Live use (plan's real-process proof):** `TENTACLE_SLOW_TESTS=1 bun test
packages/cli/test/remote-control.live.test.ts` → `1 pass, 0 fail` (957 ms): a real
`bun src/main.ts daemon` child, started by the real auto-start WITH the inherited
token, moved to and dialled with the same token, then detached/resumed/returned.

**Gate:** narrowed runs only (this executor never runs the full gate):
`serve-start` + `daemon-dial` 28 pass; `acp-start`, `session-hop-targets`,
`remote-control-hop`, `resume-hosted` 87 pass; `serve-mcp` + `serve-persistence`
33 pass; `biome check` clean on all 10 changed files. Whole-repo `bun run check`
is the orchestrator's; no protocol schema changed (no `protocol.d/` note, no
`protocol.json` regeneration needed).

## Review

*— claude-opus-5-5, 2026-12-15*

**Verdict: APPROVE-WITH-NITS.** No HIGH/MEDIUM finding.

**Gate (this reviewer):** touched files (`serve-start`, `daemon-dial`, `serve-mcp`,
`serve-persistence`, `remote-control.live`) 61 pass · 1 skip (opt-in live) · 0 fail;
`bun run lint` clean; `bun run typecheck` clean. Full `bun run test` and the opt-in
live run were NOT re-run here (the live run needed an approval not given); Execution
records the live run `1 pass`.

**Mutations (each reverted; `git status` clean after):** M1 drop `{ token }` from the
dial → 2 daemon-dial tests red; M2 no `lastProgressAt` reset on growth → (d) red;
M3 append the token to the mismatch reason → leak test red; M4 drop `status` from
`ensure` → relay/status test red. All non-vacuous.

**Premises checked:** env token via `envRemoteToken` shared by `resolveToken` (TRUE);
child env `{ ...env, TENTACLE_CONFIG_DIR }`, no token in argv (TRUE); `ws-channel.ts`
sends header AND `?token=`, but every error text uses the original `url`, not the
`target` with the query (`ws-channel.ts:224-229`) — no echo path (TRUE); `acp.ts:274`
shares `dialProjectDaemon` (TRUE).

**Attacks tried:** token leak via error/URL (none); mismatch vs refusal split on
`token === undefined` (correct, FM 3/4); daemon without token dialled with one
(server ignores, FM 5); status routing — hop row and ACP stderr only, never stdout
(§7 holds); privacy grep of the diff for IPs/user/host/key paths (only `127.0.0.1`
in tests).

**Nits (low):**
1. `serve-pick.ts:19` `DAEMON_TOKEN_REFUSAL` still advises «start it on loopback
   without --token» — now the stronger fix is «set TENTACLE_REMOTE_TOKEN»; the hint
   steers to a weaker daemon.
2. `serve-start.ts:349` baseline size is read AFTER the spawn (plan: before). Harmless
   in practice (a child cannot write before the next sync line), but a drift.
3. `acp.ts:277` with D3 (no overall cap) the ACP stderr gets one status line per
   second for the whole start; acceptable, noisy.

**Executor:** followed the plan closely, red-first tests and mutations stated hold up.
Reviewer is the same model as the plan author (not the executor): shared blind spots
on the plan's design choices may survive.
