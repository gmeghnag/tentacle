# feat/review-pairing-code — An audited one-time pairing code for the App Store review computer

> **Status:** implementation (APPROVED — owner delegated the details, 2026-12-15)
> **Branch:** `feat/review-pairing-code`
> **Size:** M · **Blast:** load-bearing (the pairing human gate) · **Suited:** strong model executes (Opus); mandatory fresh-context Review (Opus) that red-teams the human gate
> **Changelog:** none. The flags are hidden and only operators use them, and no message a normal user sees changes. If Execution changes a message a normal daemon prints, add `changelog.d/review-pairing-code.changed.md`.

## Context

*— claude-opus-5-5, 2026-12-15*

**Why.** Apple's reviewer must pair the app with a computer at a time Apple picks, and nobody will be at that computer. Today a phone pairs only after a human answers `[y/N]` and compares the code on the computer (`packages/cli/src/pair.ts:828-951`). With no terminal, the claim is declined: «a claim is never auto-accepted (decision 2)» (`pair.ts:857-869`). So the review computer cannot be paired.

**Owner decision (2026-12-15, «si procedi»)**, answering Q2 of `docs/eval/daemon-in-container.md` (branch `eval/daemon-in-container`, commit 8cd0821fd, Part C «Pairing at an unknown time», slice 4):
- The review computer may auto-accept, with no `[y/N]`, a phone that presents a one-time code the operator generated.
- The code is valid for at most 14 days, and the default is 2 phones (at most 3).
- Each pairing is logged.

On 2026-12-15 (S0) the owner also chose shape A: the review computer runs the **whole daemon inside a container**. Pairing works there since `fix/pair-in-container` was merged (main 89bb17109, `docs/fix/pair-in-container.md`). These flags are therefore not tied to `--image`.

**Constraints, from the owner's brief:**
- The flags are hidden from `--help`.
- The code comes only from a file (a read-only mount). It never comes from argv or from env visible in `ps`, and it is never logged.
- The code is at least as strong as today's pairing code.
- A normal daemon is unchanged: the `[y/N]` and the compare code stay the only path.
- §7: the phone still authenticates the computer. The only thing dropped is the computer's check of WHICH phone, and only inside this window.

**Repro (capability missing).** This was not run in this session: the sandbox denied the CLI call. Statically, the `daemon` flag table (`packages/cli/src/flags.ts:120-181`) declares no `pair-code-file`, `pair-until` or `pair-max`, and the parser refuses an unknown flag. The executor runs this on current `main` before any edit and pastes the output here. The scratch file `code.txt` holds `K7M2QX9AB3`:

```
TENTACLE_CONFIG_DIR=<repo>/.tentacle/tmp/review-pairing-code/cfg \
  bun packages/cli/src/main.ts daemon \
  --pair-code-file <repo>/.tentacle/tmp/review-pairing-code/code.txt \
  --pair-until 2026-12-29T00:00:00Z --pair-max 2
# expected today: a usage error for the unknown --pair-code-file, exit 2
```

## Implementation

*— claude-opus-5-5, 2026-12-15*

**Status: APPROVED** by the orchestrator, inside the owner's 2026-12-15 Q2 answer. Every choice below either keeps or tightens a §7 trust rule (see «Orchestrator decisions»), so there are no owner questions.

### Load-bearing assumption

**An accepted pairing is exactly two local file writes made by the process that holds the window: the registry entry first, then the decision. The daemon's handler only polls those files.** If this holds, an in-process controller can make the two writes in place of the human, with no protocol, app or handler change. Proof:
- The handler claims the window and then waits in `waitForDecision`. It succeeds when the registry holds the key, and it declines on `decision === false` (`packages/daemon/src/pairing-handler.ts:235-268, 296-336`).
- `pair` writes `writes.add`, then `writes.decide(true)` (`pair.ts:907-936`). The default writes are `addDevice` and `writePairingDecision` (`pair.ts:852-855`).
- `daemon --pair` already runs `pairCommand` in-process, with `requireLive` and `signal` (`packages/cli/src/main.ts:2173-2199`).

### Preconditions

Each fact below is verified against the source.

**The code**
- The pairing code is 10 Crockford base32 characters, which is **50 bits** (`packages/protocol/src/pairing.ts:42,48,59`; `newPairingCode`, `pair.ts:245-260`).
- The app parses exactly that length (`CODE_RE`, `pairing.ts:59`). A longer code would therefore need an app change in the very build under review, so the code stays 50 bits.
- Only `sha256(code)` reaches the disk (`pairingCodeHash`, `packages/daemon/src/device-store.ts:156-163`; `openPairing` stores `codeHash`, `device-store.ts:1342-1346`).
- `openPairing` takes a caller's `code` and `ttlMs` (`device-store.ts:1319-1346`). The default TTL is 5 minutes (`device-store.ts:136`).

**Brute-force limits today**
- A connection may send 5 wrong codes, then it is closed (`PAIRING_MAX_ATTEMPTS`, `pairing-handler.ts:30-31,48,367-378`).
- A wrong code, an expired window and a dead window all get ONE answer, `invalid_code`, so the peer learns nothing (`pairing-handler.ts:10-14,232-234`).
- There is no cap across connections. Today's only global bound is the 5-minute window.

**Window lookup and handler wiring**
- `findPairing` drops a window that has expired or whose pid is dead (`device-store.ts:1439-1462`). In-process, the pid is the daemon's own.
- One `PairHandler` is built per connection, in `acceptDevice` (`packages/daemon/src/device-accept.ts:282-303`).
- `acceptDevice` is called from two places: `relay-link.ts:944` and `ws-server.ts:564`.

**Daemon store**
- `daemonStoreDir = <configDir>/daemon/<projectKey(cwd)>` (`packages/cli/src/serve.ts:259-261`).
- The daemon holds that directory's `.lock` for its whole life, so there is one daemon per project (`serve.ts:709-731`). The review state stored there therefore has a single writer and needs no new lock.

**`daemon --pair` today**
- It requires a terminal (`packages/cli/src/launch-flags.ts:73-75`).
- Pod-daemon modes refuse the launch flags (`launch-flags.ts:52,61-66`).
- `daemon` help is static text in `main.ts` (`main.ts:569`), and the usage line is in `flags.ts:1057`. So "hidden" means "not written into either".

**Shutdown**
- The daemon's shutdown aborts `pairAbort` (`main.ts:2146-2150`).
- `pairCommand`'s `finally` closes the window and detaches its hooks (`pair.ts:707-718`).

**Where `pairCommand` writes**
- `PairOptions.show` hands the payload over as DATA instead of writing it to stdout or stderr (`pair.ts:141-148, 637-645`).

### Design

#### Flags

These are added to `daemon` in `flags.ts`, as values, and are NOT added to the usage line or to `--help`:
- `--pair-code-file <path>`
- `--pair-until <ISO date>`: required with `--pair-code-file`.
- `--pair-max <N>`: an integer from 1 to 3, default 2.

They are refused in these cases:
- `--pair-until` or `--pair-max` without `--pair-code-file`.
- `--pair` together with `--pair-code-file`, which is a `conflicts` entry.
- Any of the three on a pod daemon: they are added to `launch-flags.ts`' `LAUNCH_FLAGS`.

None of them needs a terminal.

#### Pure module `packages/cli/src/review-pairing.ts`

This module has no I/O and is fully unit-tested (§7 «logic in pure modules»). It contains:

- **Constants:** `REVIEW_MAX_DAYS = 14`, `REVIEW_MAX_DEVICES = 3`, `REVIEW_DEFAULT_DEVICES = 2`, `REVIEW_MAX_WRONG_CODES = 100`.
- **`parseCodeFile(text)`.** It trims the text and applies `normalizePairingCode`. On any other content it returns `malformed`. The reason it gives never echoes the content.
- **`checkStart({ codeHash, until, max, now, state })`.** It returns `{ start: "open", state }`, `{ start: "closed", reason }` (used up or burnt: the daemon starts with NO window) or `{ refuse: message }`. It refuses in these cases:
  - `until` is not a valid ISO date.
  - `until <= now`: expired.
  - With no state yet, `until - now > 14 days`.
  - The state's `codeHash`, `until` or `max` differs from the flags. The message is «the review state in <dir> was made with another code/date/limit — delete <file> to start a new review window».
  - The state is malformed or has an unknown `v`. The file is then left untouched.
- **`reserve(state, claim, now)`.** It refuses when the count is at `max`, when `now >= until`, or when the state is closed. Otherwise it returns the state with the acceptance appended: device id, the claim's name, and the time.
- **`noteWrongCode(state)`.** It increments the wrong-code count. At the budget it sets `closed: "wrong_codes"`.

#### State

The state lives in `<daemonStoreDir>/review-pairing.json`, mode 0600, written atomically. Its fields:

```
{ v: 1, codeHash, createdAt, until, max,
  accepted: [{ id, name, at }], wrongCodes, closed?: "used" | "expired" | "wrong_codes" }
```

The code is never stored in clear. `until` is pinned at the first start, so a restart cannot extend the 14 days or reset N.

#### Runner `packages/cli/src/review-pairing-run.ts`

The runner is called by `main` after `startDaemon` returns, when the lock is held. It does five things:

1. **Writes the state.** It creates the state, or re-reads it.
2. **Writes the paste line.** It writes `<daemonStoreDir>/review-pairing.line` (0600), which holds the payload `pairCommand` hands over through `show`. It then logs one line that does not contain the code: `review-pairing open · 0/2 used · until <date> · paste line: <path>`.
3. **Loops.** While the state is open, it calls `pairCommand` with:
   - `requireLive: true` and `signal` (the daemon's `pairAbort`, combined with the runner's own controller);
   - no `ask`;
   - `show` (the payload goes to the file, never to stdout or stderr);
   - `err` mapped to `daemon.log` lines;
   - a **`review` grant** `{ code, expiresAt: until, accept }`.

   `pairCommand` uses `review.code` instead of `newPairingCode` and `ttlMs = until - now`.
4. **Auto-confirms a claim.** In `answerClaim`, the `review` branch runs **before** the `ask === undefined` decline, in this order:
   1. `accept(claim)` calls `reserve` and writes the state.
   2. `writes.add` (the registry).
   3. `writes.decide(true)`.

   Steps 2 and 3 keep the F3 order. Reserving the slot before the registry write fails closed: a crash between the two over-counts, and can never give an (N+1)th phone. One audit line is written per acceptance: `review-pairing-accepted <deviceId> name=<untrustedText(name)>`, through `say.log`, which timestamps it. The same record is kept in `accepted[]`.

   If `accept` refuses, the claim is declined (`refuse(writes, false)`). The loop then re-reads the state and stops if it is closed.
5. **Stops.** It stops on abort (shutdown), at `until` (the window expires; the state gets `closed: "expired"` and a log line) or at `max`.

#### Wrong-code budget

This is the seam that makes the long window at least as strong as today. `PairHandlerOptions.onWrongCode?: () => void` is called from `spend` only when the reason is `invalid_code`. It is forwarded the same way as `onAudit` at each hop:
- `AcceptDeviceDeps.onWrongPairingCode`;
- `relay-link.ts` and `ws-server.ts`;
- `ServeOptions.onWrongPairingCode`.

`main` passes a late-bound closure, which only the runner fills in. On every wrong code the runner calls `noteWrongCode` and writes the state. At 100 wrong codes it closes the state for good (`wrong_codes`) and aborts the current window (`pairCommand` closes it and writes the decline). It also logs `review-pairing-closed wrong_codes`.

On a normal daemon the closure is a no-op, so behaviour is byte-identical.

**Strength.** The code is 50 bits, unchanged. Each connection still gets at most 5 wrong codes. The new part is a **hard, persistent ceiling of 100 wrong codes over the whole review window**, which survives restarts. An attacker therefore succeeds with probability at most 100 / 2^50 ≈ 8.9 × 10⁻¹⁴.

Today a 5-minute window has no cross-connection ceiling: an attacker who opens connections in parallel tries 5 codes per connection for 300 s. At about 500 connections per second that is about 7.5 × 10⁵ guesses, or about 6.7 × 10⁻¹⁰. So the review window is strictly stronger, even though it lasts 14 days.

The budget can be burnt on purpose to deny service (DoS). That needs the relay address and the computer's key, which are only in the review notes, so it is the same case as a leaked note. Recovery is a new code.

#### `main` wiring

Before `startDaemon`:
- Validate the flags.
- Read the code file, capped at 64 bytes; a missing or unreadable file is refused with its path.
- Read the state (a read only) and run `checkStart`.

Any refusal prints a clear `daemon.start_failed` and exits 1, and **`startDaemon` is not called**.

After the daemon listens, a `closed` verdict logs `review-pairing closed (<reason>, n/N used)`, and the daemon serves the phones already paired. An `open` verdict starts the runner, using the same `pairAbort` as `--pair`.

**Without `--pair-code-file`, the code path is unchanged.** No `review` grant exists anywhere, and the `ask === undefined` decline stays (`pair.ts:857-869`).

#### Orchestrator decisions

1. **Paste line.** It goes to a 0600 file in the daemon store, and the log names that path. It is not printed to stdout or stderr: the payload contains the code, and a container's stdout is captured by the engine's logs. The owner's «it prints the paste line» therefore becomes «it prints where the paste line is» plus a `cat` command in the runbook. This is stricter than printing; recommended.
2. **Wrong-code budget** of 100 across connections, kept on disk, with the 50-bit code kept. The alternative, a longer code, needs an app change in the build under review. Recommended.
3. **Reserve the slot before the registry write.** This fails closed, so an (N+1)th phone is never paired.
4. **Expired at start means refuse** (the owner's literal rule). **N used up, or budget burnt, means the daemon starts with no window**, so the reviewer's paired phone keeps working through restarts. Neither path opens a window, so neither weakens anything.
5. **A changed code, date or limit on restart means refuse.** The operator deletes the state to reset it, and the message says so. Without this, a restart could silently reset N.
6. **The window TTL is `until - now`.** One window is re-opened with the same code after each acceptance. The poll stays at `PAIR_POLL_MS` (250 ms; a cheap stat).

### Files

In dependency order:

**Daemon package**
1. `packages/daemon/src/pairing-handler.ts`: `onWrongCode` option, called in `spend` for `invalid_code`.
2. `packages/daemon/src/device-accept.ts`: `onWrongPairingCode` dependency, forwarded to `PairHandler`.
3. `packages/daemon/src/relay-link.ts` and `packages/daemon/src/ws-server.ts`: forward it, next to `onAudit`.

**CLI package**
4. `packages/cli/src/serve.ts`: `ServeOptions.onWrongPairingCode`, forwarded like `onAudit`.
5. `packages/cli/src/review-pairing.ts` (new, pure) and `packages/cli/src/review-pairing-run.ts` (new, I/O and loop).
6. `packages/cli/src/pair.ts`: `PairOptions.review`; a fixed code and TTL; the `answerClaim` review branch.
7. `packages/cli/src/flags.ts`: three daemon values and a conflict. Nothing is added to the usage line.
8. `packages/cli/src/launch-flags.ts`: pod daemons refuse the three flags.
9. `packages/cli/src/main.ts`: validation before start, the late-bound hook, starting the runner.

**Docs**
10. `docs/ops/app-review-computer.md` (new): the runbook, see below.

**Tests**
11. `packages/cli/test/review-pairing.test.ts`
12. `packages/cli/test/review-pairing-journey.test.ts`
13. Additions to `packages/cli/test/pair.test.ts`, `packages/cli/test/main.test.ts`, `packages/cli/test/launch-flags.test.ts` and `packages/daemon/test/pairing-responder.test.ts` (or the `ws-device-route` test).

**Runbook `docs/ops/app-review-computer.md`** (the eval's slice 5, adapted to shape A, the whole daemon in a container). It uses no personal hosts or IPs: «a disposable server», «a LAN address». It covers:
- **The server.** A disposable server, and rootless podman under a dedicated non-root user.
- **The image.** A container image that holds the release Linux binary, of the build whose `PROTOCOL_VERSION` the submitted app speaks. A Containerfile is given inline.
- **The config dir.** It sits on a named volume, so the identity, `relay.json`, the registry and the review state survive a restart. Without that volume the paste line dies.
- **The key.** A dedicated Anthropic key in its own Console workspace, with a $10 spend limit and Haiku 5.5. It sits in a 0600 file mounted read-only, and is read by `model.apiKeyCommand` (`cat /run/secrets/…`). It is never in the config in clear, never in env, never in the image.
  - The agent's shell runs in the same container, so it can read the key file and the identity. The eval accepted this for a disposable box (eval Part C), and the spend limit bounds it.
  - `--network none` does NOT apply here: in shape A the daemon needs egress to the relay and the model API. The runbook says so, and points to `daemon --image` as the stricter shape later.
- **The sample project.** A small git repo as the daemon's cwd, and one finished sample session, made by `podman exec -it <ctr> tentacle connect` (a loopback connection, so no pairing).
- **Tools.** Asks stay per call, with no auto-accept, no MCP servers and no hooks.
- **The code.** It is generated with:

  ```
  LC_ALL=C tr -dc '0-9ABCDEFGHJKMNPQRSTVWXYZ' </dev/urandom | head -c 10 > review-code
  chmod 600 review-code
  ```

  That is uniform over 32 symbols, so 50 bits, and the code is never echoed. The file is mounted read-only.
- **The start command.** `tentacle daemon --name "App Review" --pair-code-file … --pair-until <now + ≤14 d> --pair-max 2`.
- **The paste line.** `podman exec <ctr> cat <store>/review-pairing.line`.
- **What goes in the review notes:**
  - the paste line, and how to paste it in the app;
  - that the code works for 2 phones until the date;
  - the sample session;
  - what to try (a prompt, then approving a `shell` ask);
  - what is not available (desktop, browser and sensors).
- **Checking the audit lines.** The daemon log lines `review-pairing-accepted …`.
- **Recovering from a leaked or used-up code.** A new code means deleting the state and restarting, then replying in Resolution Center.
- **Destroying it after the verdict.** Delete the container, the volumes and the server, and revoke the key.

### Failure modes

How each case converges:

**Starting the daemon**
- **Code file missing, unreadable, a directory, over 64 bytes, or malformed:** the start is refused, the message names the path, and nothing is bound or written. The content is never echoed.
- **`--pair-until` invalid, in the past, or more than 14 days away (first start):** refused, with a usage message.
- **`--pair-max` outside 1–3:** refused.
- **The code, date or limit changed against the state:** refused, and the message names the state file to delete.
- **State file malformed, or with an unknown `v`:** refused, and the file is left untouched (never overwritten).

**While the window is open**
- **N reached:** the window closes and `closed: "used"` is set. Later claims get `invalid_code` (no window). A restart starts the daemon with no window.
- **`--pair-until` passes while running:** `findPairing` drops the expired window (`device-store.ts:1455-1458`) and `pairCommand`'s wait returns at expiry. The runner sets `closed: "expired"` and logs it, and the daemon keeps serving. A restart after the date refuses to start, as the owner asked.
- **Two phones claim at once:** the claim is exclusive (`wx`) for the whole computer (`pairing-handler.ts:15-16`). The second phone gets `used` or `invalid_code` and retries after the first is answered (within about 250 ms).
- **Crash between `reserve` and the registry write:** over-counted by one (fails closed). The phone saw `timeout`, retries, and uses a slot if any is left.
- **Crash between the registry write and the decision:** the phone is paired (F3, the registry decides).
- **Registry write fails:** declined. The slot is already reserved, so it fails closed, and an audit line names the failure.
- **State write fails during `reserve`:** declined, and nothing is added to the registry.
- **State write fails during `noteWrongCode`:** the runner closes the window for this run and logs it (fails closed). A restart re-reads the last count that landed.
- **Brute force:** 5 wrong codes per connection, plus 100 in total over the review. After that the window is closed for good.
- **Shutdown (Ctrl+C or SIGTERM) during a claim:** `pairAbort` aborts. `pairCommand` writes the decline and closes the window (`pair.ts:887-893, 707-718`).

**Normal daemons and others**
- **A normal daemon whose store holds a stale `review-pairing.json`:** ignored. Only the flag reads it, so the `[y/N]` stays.
- **A pod daemon given the flags:** refused (`launch-flags`).
- **Version skew between the app and the daemon:** `VersionMismatch` at `initialize`. The runbook pins the build.

### Tests

Each test is shown red before green (§9) on the property's assertion, not on an import error. A mutation is listed where the test could pass vacuously.

**`review-pairing.test.ts`** (the pure module)
- `checkStart` refuses: a missing date, an invalid date, a past date, a date more than 14 days away, max 0, max 4, a mismatched hash, date or max, and a malformed state.
- It returns `closed` for a used-up state and for a burnt one.
- `reserve` refuses the (N+1)th claim and any claim after `until`. Mutation: drop the cap check, and the (N+1) test turns red.
- `noteWrongCode` closes the state at 100.

**`pair.test.ts`** (the real store, injected `writes`, no relay)
- **(a) A valid grant means the claim is auto-accepted with no `ask`.** This is red today: `pair.no_terminal` declines. It also asserts:
  - the order: the slot is reserved, then the registry is written, then the decision (`PairWrites` spy);
  - exactly one audit line, holding the device id, the name and the time.
- **(b) An (N+1)th claim is refused,** and the registry is unchanged.
- **(c) After `until`, the claim is refused and the window's files are gone.**
- **(d) No grant means no auto-accept, even with a review state on disk for the same code.** The claim is declined with no `ask`, and with an `ask` the `[y/N]` is asked. Mutation: let `answerClaim` auto-accept whenever `ask` is absent, and (d) turns red.

**`main.test.ts`** (the `startDaemon` spy)
- **(e) A missing file, a malformed file, an expired date, or a date more than 14 days away means exit 1 with the message, and `startDaemon` is NOT called.**
- **(f) A restart keeps the count.** A state with 1/2 used, then a second `main` start: the first claim is accepted, and the second is refused as used up.
- **(g) `daemon --help` and the usage text do not mention `pair-code-file`.**
- **(h) `daemon` with no flags never starts the runner** (a seam spy). `daemon --pair` with no terminal is still refused (existing `launch-flags.test.ts:96`).

**`launch-flags.test.ts`**
- `--pair` with `--pair-code-file` is refused.
- `--pair-until` alone is refused.
- A pod daemon given any of the flags is refused.

**Daemon handler test**
- `onWrongCode` fires once per `invalid_code` and never for `used` or `update_app`.
- Runner level: the 100th wrong code closes the window, and a claim with the right code afterwards gets `invalid_code`.

**Journey test `review-pairing-journey.test.ts`**, for the core user journey:

> *The operator starts the daemon with the code file, and nobody stays at the computer → Apple's reviewer pastes the line from the review notes into the app → the app shows the computer, paired with no human → the reviewer opens a session in the sample project.*

- Setup: a real `startDaemon` on loopback with a local relay, as in `serve-relay.test.ts:496-563`, plus the runner wired exactly as `main` wires it.
- The fake phone reads `review-pairing.line`, then `parsePairingPayload` → `pairDevice` (`@tentacle/client/pairing`, with its real `perProject: true`). No human answers.
- It then dials `/e2e` as the device (the pattern of `serve-devices.test.ts:201`), sends `initialize` with the app's real capabilities, then `session/new`. It asserts the session id is returned and is listed by `session/list`.
- Cross-cutting rules the journey crosses:
  - **Permission routing:** the session's asks still go to the phone; auto-accept is off.
  - **Single broker:** the daemon's broker.
  - **Persistence ownership:** the daemon writes the session.
- Red today: no paste line file exists.
- Mutation: remove the review branch in `answerClaim`, and the journey times out at the pairing step.

## Execution

*— claude-opus-5-5, 2026-12-15*

Built in the plan's order (daemon → cli → docs), one narrow test file per slice.

**Repro first.** On current `main`, `daemon --pair-code-file <f> --pair-until … --pair-max 2`
exits **2**, `unknown option --pair-code-file` — the capability was missing, as
stated. `packages/cli/src/review-pairing.test.ts` and the journey test were then
written red (the refusal, and `pair.no_terminal`, before the branch existed).

**Daemon package**
- `packages/daemon/src/pairing-handler.ts`: `PairHandlerOptions.onWrongCode`,
  called in `spend` only for `invalid_code` (never `used`/`update_app`).
- `packages/daemon/src/device-accept.ts`: `AcceptDeviceDeps.onWrongPairingCode`,
  forwarded as `onWrongCode`.
- `relay-link.ts`, `ws-server.ts`: forward it next to `onAudit`.

**CLI package**
- `review-pairing.ts` (new, pure): the constants, `ReviewState` + its 0600
  atomic persistence contract, `readReviewStateText`, `parseCodeFile`,
  `checkStart`, `reserve`, `noteWrongCode`; the digest only, never the code.
- `review-pairing-run.ts` (new, I/O): `planReviewStart` (flags → `none` /
  `refuse` / `closed` / `open`, all refusals text, no code echoed),
  `startReviewPairing` (state + paste line at 0600, the `pairCommand` loop with
  the review grant, `reserve` on accept, the `review-pairing` /
  `-closed` / `-accepted` audit lines). Its `ReviewPlan` union is named apart
  from `review-pairing.ts`'s start verdict.
- `pair.ts`: `PairOptions.review`; `code`/`ttlMs` from it; the review branch in
  `answerClaim` **before** the `ask === undefined` decline; `answerReviewClaim`
  checks `pairAbort`, then expiry, then `reserve` → `writes.add` → audit →
  `writes.decide(true)`.
- `serve.ts`: `ServeOptions.onWrongPairingCode`, forwarded like `onAudit`.
- `flags.ts`: the three daemon values and the `pair`/`pair-code-file` conflict;
  nothing added to the usage line.
- `launch-flags.ts`: the three flags in `LAUNCH_FLAGS` (pod refusal) and the
  `--pair-until`/`--pair-max` needs `--pair-code-file` orphan check.
- `main.ts`: `planReviewStart` before `startDaemon` (a`refuse` is
  `daemon.start_failed`, exit 1, nothing bound or written), the late-bound
  `onWrongPairingCode` closure, and the runner started after `listen` with
  `pairAbort.signal`; a `closed` plan logs `review-pairing-closed` and starts no
  window.

**Docs**
- `docs/ops/app-review-computer.md` (new): the runbook — disposable server and
  rootless podman, the Containerfile, the config dir on a named volume, the model
  key via `apiKeyCommand`, the sample project and session, the code generation
  with `tr`, the start command, the paste line, the review notes, the audit
  lines, the recovery and the teardown. No hosts, addresses or keys.

**Tests (all green, run per slice, then together)**
- `packages/cli/test/review-pairing.test.ts` — 21 (pure + runner level: 0600
  state and line, restart keeps the count, the 100th wrong code closes and
  aborts).
- `packages/cli/test/pair.test.ts` — 38 (incl. (a) auto-accept with no `ask` and
  the order reserve → registry → decision, one audit line; (b) N+1 refused with
  an unchanged registry; (c) after `until` refused; (d) no grant → declined even
  with the review state on disk).
- `packages/cli/test/launch-flags.test.ts` — 16 (conflict, orphan, pod refusal).
- `packages/cli/test/main.test.ts` — `-t "review computer"`, 3 (every refusal
  before `startDaemon`, a malformed state untouched; a normal daemon writes no
  state; `--help`/usage hide the flags).
- `packages/daemon/test/ws-device-route.test.ts` — `-t "wrong-code seam"`, 1.
- `packages/cli/test/review-pairing-journey.test.ts` — 1, the core journey
  (below).

Together: `76 pass / 0 fail` across the four CLI files; the daemon seam 1/1.

**Mutations (shown red, then reverted)**
- No review branch in `answerClaim` → (a) red, and the journey times out at
  pairing (`PairingRefused: the computer did not answer in time`, ~5.2 s).
- `reserve` without the cap check → (N+1) red.
- `noteWrongCode` without the ceiling → the ceiling test red.
- `pairing-handler` without the `onWrongCode` call → the seam test red.

**Journey — as built.** A real `startDaemon` on loopback with a local relay, the
runner wired exactly as `main` wires it. The fake phone reads
`review-pairing.line`, `parsePairingPayload` → `pairDevice` (real
`perProject: true`), with nobody answering; the acceptance audit line is on the
log and `state.accepted[0].id` is the new device. It then dials `/e2e` as the
device, `initialize` OK, `session/open {create: true}`, and that id is in
`session/list`. Asks stay the daemon broker's; auto-accept is off; the daemon
writes the session.

**Drift from Implementation**
- **`session/new` no longer exists** (protocol: replaced by `session/open`), so
  the journey opens `session/open {create: true}` and asserts the id is returned
  and listed by `session/list` (entry field `sessionId`, not `id`).
- **(f) restart-keeps-the-count is tested at runner level**, not in
  `main.test.ts`: the `startDaemon` spy hosts no window, so a restart there
  could only assert that a plan was computed. The main-level claim it would need
  (a window answering twice) lives in the runner test instead, where a real
  `pairCommand` fake can claim.
- **The wrong-code handler test** went into `ws-device-route.test.ts` (the plan's
  alternative), not `pairing-responder.test.ts`, because the seam crosses the
  WS device route.
- **Every `--pair-code-file` refusal exits 1** through `daemon.start_failed`
  (the plan only pinned the missing-file case), and none of them binds, writes
  or echoes the code.
- **Changelog:** none — the flags are hidden and no message a normal daemon
  prints changed (checked: `pair.ts`'s only new output is the review branch's
  own line, which a normal daemon never reaches).

### Fix round 1

*— tentacle agent, 2026-12-15* (the harness exposes no model id; executor of
fix round 1 against Review round 1)

**Finding 1 (HIGH) — FIXED.** `review-pairing-run.ts`:
- a window that returned non-zero having taken no slot (the state's accepted
  count unchanged, the state still open) is logged once
  (`review-pairing-retry`, its exit and wait) and retried only after
  `REVIEW_RETRY_DELAY_MS` (3 s), through an abortable `setTimeout` from
  `node:timers/promises` (`pause`) — so the daemon's timers and its SIGTERM
  handler run, and a permanent refusal cannot flood stderr;
- an adjacent hole the finding's class implies: an external abort
  (`options.signal`) aborted `pair`'s signal but never set `stopped`, and
  `pair` returns at once on an aborted signal — the same hot loop. `forward`
  now calls `stop()`, and the retry is skipped once the runner is aborted.

A declined claim now also waits up to 3 s before the window re-opens (a guess
rate limit); a window that ends at `until` still closes without a wait.

**Evidence (red → green).** Repro `.tentacle/tmp/review-pairing-code/hotloop.ts`
(a `pair` failing at once, a 50 ms timer, a 3 s watchdog): before, `timeout 6`
killed it, exit 124, neither timer fired; after, `timer fired after 1 calls` /
`done`, exit 0.

**Tests** (`packages/cli/test/review-pairing.test.ts`, both red first at
`expect(calls).toBe(1)` with `Received: 51` — the microtask chain — and the
timer never set):
- «a window that failed to open is not retried in a hot loop: the daemon's
  timers still fire»;
- «the daemon's shutdown ends the loop even when the window keeps refusing»
  (the `start` helper gained a `signal` override).

**Mutations (reverted).** Dropping `await pause(...)` → the hot-loop test red
(51 calls, timer starved); `forward` back to `abort.abort()` → the shutdown
test red (51 calls). Green again after each revert.

**Verification run here** (the orchestrator runs the full gate):
`review-pairing.test.ts` 23 pass / 0 fail; `review-pairing-journey.test.ts` 1/1
(10 further combined/alone runs green; one first combined run failed at
~5.07 s — a timing flake not reproduced in 10 runs); `pair.test.ts` 38/0;
`main.test.ts -t "review computer"` 3/0; `bunx biome check` on both changed
files clean.

## Review

### Round 1

*— claude-opus-5-5, 2026-12-15* (fresh context; same model family as the planner, different from the DeepSeek executor)

**Verdict: REQUEST-CHANGES**

**Findings**

1. **HIGH — runner hot-loops and starves the daemon's event loop** (`packages/cli/src/review-pairing-run.ts:265-291`). When `pairCommand` returns early with an error, the `while` loop calls it again at once, with no backoff and no stop. The early returns include `pair.ts:524` (identity unreadable), `:587` (no address), `:602` (`requireLive`: record unreadable) and `:648` (`openPairing` failed, e.g. disk full). `computerPq` is memoized, so each pass only resolves microtasks. The daemon then serves nothing, its SIGTERM handler never runs, and stderr floods (the container log fills the disk). Repro `.tentacle/tmp/review-pairing-code/hotloop.ts`: with an injected `pair` that fails, and again with the REAL `pairCommand` and no daemon record, neither a 50 ms timer nor a 3 s watchdog fired; both were killed at the time limit. Fix: on a non-zero return that took no slot, wait before retrying (abortable, a few seconds, one log line), or stop the runner and log `review-pairing-closed`. Add a test where the timer must fire.

**Gate (touched files):** 240 pass / 0 fail (5 files: 99, plus `main.test.ts`: 141). `bun run lint` clean; `bun run typecheck` clean. The full `bun run test` was not run.

**Mutations (all reverted; `git status` clean afterwards):**
- review branch disabled in `answerClaim` → `pair.test` (a) fails, and the journey fails at about 5.3 s;
- `onWrongCode` fired on `used` instead of `invalid_code` → `ws-device-route` seam test fails;
- cap check relaxed to `max + 1` → `reserve` (N+1) test fails.

**Attacks tried:**
- Hot loop on an early `pairCommand` failure: **found** (#1).
- Wrong-code budget overshoot under parallel guesses: the window file stays until `pair` notices the abort, so a few extra guesses get through. Negligible at 50 bits; not a finding.
- `--pair` with `--pair-code-file`, an orphan `--pair-until`, a pod daemon given the flags: all refused (tests pass).
- Restart with another code, date or limit: refused. A state that is closed (used or burnt): the daemon starts with no window.
- Privacy scan of the diff: `203.0.113.8` is the TEST-NET documentation range. "iPhone di Gabriel" is an existing fixture used in 13 files on main. The runbook uses generic hosts and `/run/secrets/…`. Nothing to flag.

**What holds:**
- The auto-accept is reachable only with a `review` grant.
- The order (slot reserved, registry, decision) fails closed.
- A normal daemon passes no hook.
- The journey test is non-vacuous.

### Round 2

*— claude-opus-5-5, 2026-12-15* (the same fresh-context reviewer as round 1; this round checks `git diff HEAD~1`)

**Verdict: APPROVE**

**Finding 1 (the hot loop) is fixed.**
- After a failure that took no slot, `review-pairing-run.ts` now waits 3 s before retrying. The wait is `pause()`, and an abort wakes it at once.
- The daemon's shutdown now calls `stop()` and no longer only aborts, so the loop ends.
- The round-1 repro (`.tentacle/tmp/review-pairing-code/hotloop.ts`) now passes, with the injected `pair` and with the real `pairCommand` alike: the 50 ms timer fires and one `review-pairing-retry exit=1 wait=3000ms` line is logged.

**Mutations** (reverted; `git status` clean afterwards):
- The pause replaced by a no-op: both new tests fail (`calls` is 51, expected 1).
- `forward` reverted to `abort.abort()`: the shutdown test fails (51, expected 1).

**Regression check:** `pairCommand` returns 0 only when a claim is accepted (`pair.ts:979`, `:1080`), and an acceptance always takes a slot. So the condition `verdict !== 0 && accepted unchanged` leaves no fast path that skips the wait. When the registry write fails after a slot is reserved, the runner re-opens the window without waiting. That is not a hot loop: the next round waits for a phone's claim.

**Gate:** the 6 touched files give 242 pass and 0 fail. `bun run lint` and `bun run typecheck` are clean. The full `bun run test` was not run.
