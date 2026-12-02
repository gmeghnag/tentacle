# fix/mobile-offline-scope — One stopped project must not make the others look offline

> **Status:** implementation — **APPROVED** (details delegated by the owner, 2026-12-02)
> **Branch:** `fix/mobile-offline-scope`
> **Type:** fix · **Size:** M · **Blast:** cross-module · **Suited:** Sonnet plan/review, DeepSeek exec
> **Changelog:** `changelog.d/mobile-offline-scope.fixed.md`

## Context

*— claude-opus-5-5, 2026-12-02*

**Report (owner, 2026-12-02 ~16:50, live).** Three folders on the Mac, each with
its own `tentacle daemon`, all paired with the phone. Stopping ONE daemon made
all three read offline on the phone for about a second. Then the two that were
still running came back. Expected: only the stopped one changes.

**Answer.** The shared-connection idea is ruled out. The phone app has two
places where a healthy project is drawn offline before it has been asked.

| Scene (repro below) | What A, B, C show | Verdict |
|---|---|---|
| A stopped, screen in front; relay, Ctrl+C | only A changes | not the cause |
| A stopped, screen in front; direct, Ctrl+C | only A changes | not the cause |
| A killed (SIGKILL); relay and direct | only A changes | not the cause |
| **App comes back to the foreground** | **all 3 offline** | **cause 1** |
| **Drawer opened, links not dialled yet, A stopped** | **all 3 drawn offline for 5.2 s; B and C had answered at 27 ms** | **cause 2** |

**What is NOT confirmed.** The report does not say which screen was open, or
whether the app had been in the background. With the screen in front the whole
time, the report did not reproduce in four runs. Both causes give the same
picture, but neither is proven to be the one the owner saw:

- Cause 1 does not need a stopped daemon at all (the control shows it too).
  On the Computers screen it lasts until the next look, up to 15 s.
- Cause 2 lasts as long as the slowest probe. On a fast answer it is a short
  flash; with a dead project on the relay it was 5.2 s here.

The owner's live check at the end settles it.

**Trigger / magnitude / collateral.** Trigger: the screen asks while links are
reconnecting (cause 1), or waits for every probe (cause 2). Magnitude: tied to
state (time to reconnect; slowest probe), not a constant. Collateral: the
section header also flips to `Offline · 0 of 3 projects running`, and B or C
briefly says "Stopped", which is false.

**Candidate layers.**

- (b) relay / transport: **refuted.** Four runs with three real daemon processes
  and the real relay code. No `LINK` event for B or C in any of them. Each
  project has its own relay id, and the store refuses one phone key for two
  projects (`this device key is already paired … for another project`).
- (a) app: **confirmed in part.** It does not hold one state per computer: links
  are per record (`apps/mobile/src/link-registry.ts:38`). But it asks too early
  and, in the drawer, paints too late.

**Limits of the repro.** Local relay, not the hosted one. Bun's WebSocket, not
the iPhone's. The screen logic is the app's own pure modules, driven by a copy
of `observeOne` / `loadRows` because `App.tsx` cannot be imported by a script.
Discovery updates to the phone were not driven; reading
`packages/daemon/src/connection.ts:837` shows a phone is only told about its own
daemon.

**Mac parity.** A search of `packages/tui/src`, `packages/cli/src/tui-sessions.ts`
and `packages/cli/src/session-resume.ts` for "offline" / "unreachable" found no
per-project online state, so there is nothing to fix there. `/sessions` was not
run live.

**Repro** (2026-12-02, this branch, no code changed). The two scripts and the
bundler step are in the Appendix. Output, trimmed to the lines that matter:

```text
relay SIGINT stop        (the other three stop runs are the same)
  7364 === SIGINT to A
  7372 LINK mac.A {"state":"reconnecting",…}
  7372 SCREEN Online · 2 of 3 projects running | A=Stopped B=New C=New

relay SIGINT fg          (A stopped while the app was in the background)
  8867 === app active again: resume every link, then the screen's one probe round
  8873 PROBE mac.A / mac.B / mac.C failed: not connected to the daemon
  8873 SCREEN Offline · 0 of 3 projects running | A,B,C=Not reachable
  8902 LINK mac.B {"state":"up"}      8903 LINK mac.C {"state":"up"}

relay SIGINT fg-nostop   (control: nothing stopped — same picture)
  8851 SCREEN Offline · 0 of 3 projects running | A,B,C=Not reachable
  8882 LINK mac.A {"state":"up"}

relay SIGINT drawer
  7354 DRAWER opens: A,B,C=offline/Connecting…
  7381 probe mac.B ok=true at +27ms (not painted)   mac.C the same
 12584 DRAWER +5230ms: A=offline/Offline B=online/Online C=online/Online

relay SIGINT drawer-nostop   (control)
  7329 DRAWER +14ms: A,B,C=online/Online
```

## Implementation

*— claude-opus-5-5, 2026-12-02* — **APPROVED**

### Load-bearing assumption

A link that is reconnecting rejects a read AT ONCE, and the app treats that as
an answer about the project.

- `observeOne` calls `sessionList` straight away (`apps/mobile/App.tsx:898-900`).
- A read on a link that is not up rejects with "not connected to the daemon"
  (`packages/client/src/remote-client.ts:1341` and its siblings).
- That failure becomes "Stopped" or "Not reachable"
  (`apps/mobile/src/project-rows.ts`, `failedState`).

Proven by running it: `fg-nostop` shows three false failures, and the links are
up 31 ms later.

### Preconditions

- Coming back to the foreground re-probes (`App.tsx:1371-1381`) and, in another
  listener, resumes the links (`App.tsx:3287-3295`).
- The next look is 15 s later (`REPROBE_MS`, `project-rows.ts`).
- The drawer sets its rows only when every probe has landed
  (`App.tsx:1021-1023`, `App.tsx:1775`). The Computers screen already paints each
  one as it lands (`App.tsx:1331-1340`): reuse that.
- The drawer draws a project not asked yet with the offline dot
  (`drawer-list.ts:233`, `drawer-list.ts:345`). `StatusDot` already has a neutral
  `wait` tone (`ui/StatusDot.tsx:10`).
- The client only offers a status subscription, with no "current status" read
  (`remote-client.ts:2421`). A link handed out by `openComputer` is up.
- A tap waits at most `TAP_WAIT_MS` = 4 s (`project-rows.ts`).

### Design

**1. Wait for a reconnecting link before judging it.** New pure module
`apps/mobile/src/probe-link.ts`:

- `trackLink(link)` remembers the last status, starting at `up`.
- `linkSettled(tracked, timer)` returns at once when the link is up or stopped.
  When it is reconnecting, it waits for the first of: `up`, `stopped`, a
  `reconnecting` event that carries an `error` (an attempt failed), or
  `PROBE_LINK_WAIT_MS` = 3 000. Then the probe runs as it does today.

A row keeps its last state while it waits, because `withObservation` runs only
when a probe lands. So B and C never change.

**2. Ask again when a link comes up.** While the Computers screen is in front, a
link's `up` re-probes that ONE record. Without this, a reconnect slower than 3 s
would still read offline until the 15 s look.

**3. Paint the drawer row by row.** The body of `loadRows` moves to a pure
`probeRows(entries, observe, onRow)` in `probe-round.ts`. The drawer merges each
row by id as it lands. The returned promise still resolves with all rows, so
other callers are unchanged.

**4. "Not asked yet" is not "offline".** `ComputerTone` gains `wait`.
`drawerTitle` and `drawerComputers` use it when there is no row. The word stays
"Connecting…", so nothing is told by colour alone. `canCreate` stays false.

#### Orchestrator decisions

- **D1 — fix both causes.** Either one draws a healthy project offline.
  Recommended and chosen.
- **D2 — wait limit 3 s.** Cost: a project that really stopped may say "Stopped"
  up to 3 s later than today. Chosen: it must stay under the 4 s tap wait.
- **D3 — do not remember drawer rows across screens.** A freshly opened drawer
  says "Connecting…" until each project answers. Remembering rows would need
  forgetting rules on re-pair. Not in this fix.
- **D4 — no relay, daemon or protocol change.** The evidence does not point
  there.

None of these touches an AGENTS §7 trust rule.

### Files

1. `apps/mobile/src/probe-link.ts` (new) — `trackLink`, `linkSettled`.
2. `apps/mobile/src/observe-record.ts` (new) — `observeOne` moved out of
   `App.tsx` with its inputs passed in, then the wait added.
3. `apps/mobile/src/probe-round.ts` — `probeRows`.
4. `apps/mobile/src/computer-status.ts`, `apps/mobile/src/drawer-list.ts` — `wait`.
5. `apps/mobile/App.tsx` — wiring only.
6. `apps/mobile/src/screens/SessionsDrawer.tsx` — only if the type needs it.
7. Tests, and `changelog.d/mobile-offline-scope.fixed.md`.

### Failure modes

| Case | What happens |
|---|---|
| Link never comes back | 3 s limit, then the probe fails as today |
| Link stopped (revoked) | no wait; the verdict shows at once |
| Link drops again after the wait | the read rejects, as today; the `up` re-probe fixes the row |
| App goes to the background while waiting | the limit ends the wait; leaving the screen drops the result |
| Link replaced (re-pair, Retry) | the tracker belongs to the link object, so it goes with it |
| Two probes of one record overlap | last one to land wins, as today |
| Listener or timer left behind | `linkSettled` removes both however it ends |
| Drawer closed, or a project removed, mid-round | a late row is dropped |
| No project paired | no row, no wait |
| Older daemon | nothing on the wire changes |

### Tests

Move the code first, with no change in behaviour. Then write each test and see
it fail **on its assertion**, not on a missing import. Then fix.

- **T1** (`observe-record.test.ts`): three fake links reconnecting; the probe
  round starts; B and C come up. Expect no failed observation for B or C, and no
  section that is `offline` at any landing. Red today: the read rejects at once.
- **T2**: A's attempt fails (a status with `error`) → A alone fails, without
  waiting for the limit.
- **T3**: nothing happens → the probe runs at exactly 3 000 ms on a fake timer;
  stopped and up links do not wait; no listener is left.
- **T4** (`probe-round.test.ts`): A hangs; B and C's rows are delivered while A
  is still pending. Red today: rows arrive only all together.
- **T5** (`drawer-list.test.ts`, `drawer-items.test.ts`): no row → tone `wait`,
  word "Connecting…", `canCreate` false. `drawer-list.test.ts:205-212` pins
  `offline` today and changes with it.
- **T6** (link test, real relay): suspend and resume three real links with
  daemon A stopped, run one round, B and C never fail. Poll conditions with a
  timeout that throws; no fixed sleep.
- **T7**: an `up` re-probes only its own record, and not when the screen has left.

Mutations: drop the wait → T1 and T6 red; drop the per-row delivery → T4 red.

### Validation

- Mobile tests need `apps/mobile`'s packages. They are not installed in this
  worktree: `link-absent-relay.test.ts` failed here on a missing
  `@tentacle/transport/noise`. Install before starting.
- Re-run the Appendix repro on this branch first. Afterwards `observe` in it must
  call the new `observe-record.ts`, so that it tests the fix and not its own copy.
- `bun run check`, then simulator screenshots of the drawer and Computers screen.
- **Owner live check:** stop one of three daemons (1) with the Computers screen
  in front, (2) with the app in the background, (3) then open the drawer. Only
  the stopped folder may read offline. If (1) still fails, this fix did not
  cover it: export the app log, whose `ws-close` lines show which links dropped.

### Notes / debt

- The hub's "New session" also waits for every project's probe
  (`App.tsx:1999`), so a dead project can delay it. Left out: it is not an
  offline state. Propose it to the owner as its own item.

## Execution

*— claude-sonnet-5-5, 2026-12-02*

**Load-bearing check:** the read-rejects-at-once assumption was re-confirmed by
T1/T6 red runs below (a reconnecting link rejects with "not connected to the
daemon" and the probe records it as a failure).

**As built (dependency order).**

1. `computer-status.ts:11` `ComputerTone` gains `wait`; `drawer-list.ts` (`drawerTitle`,
   `drawerComputers`) use it for "not asked yet". T5: `drawer-list.test.ts`,
   `drawer-items.test.ts` changed to `wait`, red on the assertion first.
2. `probe-round.ts`: `probeRows` (per-row `onRow`), `mergeRow`. T4 red against an
   all-at-once baseline, then green.
3. `probe-link.ts` (new): `trackLink` (WeakMap per link), `linkSettled`.
4. `observe-record.ts` (new): `observeOne` moved out of `App.tsx` with deps injected,
   plus the wait. T1-T3 in `observe-record.test.ts`, red with the wait line
   disabled, green with it.
5. `reprobe-on-up.ts` (new) + `reprobe-on-up.test.ts` (T7).
6. `App.tsx`: wiring only: `OBSERVE_DEPS`, `trackLink(link)` in the registry's `open`,
   `loadRows(onRow)` over `probeRows`, drawer merges rows by id, Computers screen
   `reprobeOnUp`.
7. T6 `offline-scope-relay.test.ts`: three real in-process daemons, one real relay,
   real links; suspend, stop A, resume, one round.

**Drift from the plan.**

- `linkSettled` also returns at once when the link is ALREADY `reconnecting` with an
  `error` (an attempt already failed): a dead project in backoff would otherwise
  wait the full 3 s on every look.
- `reprobeOnUp` takes a `wants(id)` predicate (App passes: the record's last probe
  failed), so a normal `up` does not double the probe that is already waiting.
- `SessionsDrawer.tsx` needed no change (`StatusDot` already has `wait`).
- T6 loads the daemon packages by computed path so `tsc -p apps/mobile` does not
  follow the CLI. After `suspend()` it polls until the tracked status leaves `up`
  (an immediate resume reads "connection closed" from a still-open socket, a
  different, unrealistic sequence).
- `bun install` was run in the worktree for the mobile packages.

**Mutations.**

- Drop the wait (`observe-record.ts` `linkSettled` call): T1, T2, T3 and T6 red
  (T6: B and C "not connected to the daemon").
- Drop per-row delivery (`probeRows` `onRow` in the landing callback): T4 red.
- Drop `options.live()` in `reprobeOnUp`: T7 "not when the screen has left" red.
  All three reverted; the final run is green.

**Evidence.** `bun test` on probe-round, observe-record, reprobe-on-up,
offline-scope-relay, drawer-items, drawer-list: 64 pass, 0 fail; 9 App/computer
wiring files: 89 pass. `tsc -p apps/mobile` clean; biome clean on `apps/mobile`.

**Not verified.** The simulator gate and screenshots were not run, and the owner's
live check (Validation) is still open.

### Fix round 1

**F1 (HIGH) — FIXED.** `probe-link.ts` `settled()` now ends the wait only on
`up`/`stopped` (or the limit); a `reconnecting` carrying an `error` no longer ends
it (`"no connection after 15s"` after a long absence is not an answer about the
project). Cost: a truly down daemon reads "Not reachable" up to 3 s later.
Test: `observe-record.test.ts` T2 rewritten (stored error before the wait + a late
error during it; no read until `up`). RED on the old rule (`reads` 1, expected 0),
GREEN after. Mutation: restoring `|| status.error !== undefined` = the red run.

**F2 (MEDIUM) — FIXED.** `wait` is now drawn as a faint filled dot (opacity 0.4),
`offline` stays a ring: the shape differs, not only the hue. Pure rule in
`status-dot-shape.ts` (`dotShape`), used by `StatusDot.tsx`; test
`status-dot-shape.test.ts`. Mutation: `wait` → `"ring"` makes it fail (seen), reverted.
Changelog fragment reworded ("faint dot").

**Evidence.** observe-record, status-dot-shape, probe-round, reprobe-on-up,
offline-scope-relay: 20 pass, 0 fail; biome clean on the 5 touched files.
Not run: simulator gate, full gate (the script runs it).
Housekeeping: the Review noted the signature mismatch; the exec commit says
deepseek, the Execution section was signed `claude-sonnet-5-5`.

*— claude-sonnet-5-5, 2026-12-02*

## Review

**Verdict: REQUEST-CHANGES.** The fix works after a short absence. After about
15 s in the background, healthy projects still read offline.

**1. HIGH — a long absence skips the wait** (`apps/mobile/src/probe-link.ts:53`).

While the app is away, the next connection attempt is held. After 15 s the
client gives up on it and reports an error (`remote-client.ts` `dialChannel`,
`LIVENESS_MS`). That error says nothing about the project, but `settled()` treats
it as a failed attempt. The probe then asks at once and fails. Two ways in:

- App still running while away: the error is already stored on return. A new
  held attempt is under way, so `linkResumed` returns null and no status clears it.
  Here the cause is the executor's extra rule "already failed → do not wait".
- App frozen by iOS: the late 15 s timer fires right after return, during the
  wait. Here the planned rule "an error ends the wait" is the cause.

Run with the real `RemoteClient` and the real foreground gate, a healthy in-memory
daemon, and a 60 ms connection time:

```text
away 1000 ms            +68 up   +74 PROBE ok
away 18500 ms           status at return: reconnecting, error "no connection after 15s"
                        +0 PROBE FAILED not connected to the daemon   +68 up
away 16000 ms, frozen   +1 error "no connection after 15s"
                        +1 PROBE FAILED not connected to the daemon   +956 up
```

The Computers screen corrects itself when the link comes up. The drawer does not
follow links, so a row that failed there stays offline until it is reopened. T6
misses this because it resumes at once. The "frozen" case blocks the JS thread;
a real iPhone was not used.

Needed: an error from before the return, or from a held attempt, must not end the
wait. Add a red test for both cases.

**2. MEDIUM — the new dot looks the same as the offline dot**
(`apps/mobile/src/ui/StatusDot.tsx:24-26,42`). `wait` and `offline` share one
colour and one ring. The word "Connecting…" was already there, so Design 4 changes
nothing on screen. The changelog says the dot is "neutral … instead of the offline
ring", which is false. T5 checks only the tone's name. Draw it differently (not by
colour alone), or remove the claim.

**Premises.**

| Premise | Result |
|---|---|
| A read on a link that is not up rejects at once | TRUE (seen in finding 1) |
| `StatusDot` has a neutral `wait` tone | FALSE in effect: same drawing as `offline` |
| Drawer waited for every probe | TRUE; now row by row |
| Symptom repro on `main` | not re-run |

**Attacks that found nothing.** Order of `trackLink` after `suspend` (the drop
event comes later); leftover listeners and timers; a broken record's row; a late
row for a removed project (the drawer draws from its records list); private
details in the diff.

**Mutations.** Wait dropped → T1, T2, T3, T6 red. Per-row delivery dropped → T4
red. Both reverted, code tree clean. `mergeRow` has no test of its own.

**Gate.** Six touched test files: 64 pass, 0 fail. Lint and typecheck clean. Not
run: the full `bun run check`, the simulator gate, screenshots.

**Executor.** Tests are real and drift was declared, but the drift was not tested
against a long absence. The Execution section is signed `claude-sonnet-5-5`; the
commit says `exec (deepseek)`. One of the two is wrong. The plan and this review
come from the same model, so they may share blind spots.

*— claude-opus-5-5, 2026-12-02*

### Round 2

**Verdict: PASS.** Both findings are fixed. No new HIGH or MEDIUM.

| Round 1 finding | Now | Proof |
|---|---|---|
| 1. Long absence skipped the wait | Fixed | My round 1 test: 1 s away, 18.5 s away and 16 s frozen all read ok (2 of 3 failed before) |
| 2. Waiting dot looked like offline | Fixed in code | `wait` is a faint filled dot, `offline` a ring; the changelog now matches |

**Mutations.** Old error rule put back → T2 fails (1 read, expected 0). `wait`
drawn as a ring → the dot test fails. Both reverted, code tree clean.

**Regressions checked.**

- The Computers screen also draws `wait`, for "checking" rows. They get the faint
  dot too. The meaning is the same, so this is fine.
- A tap still works: the 3 s limit is under the 4 s tap wait.
- A project that is really down now takes up to 3 s to say so. D2 accepts this.

**LOW, not blocking.**

- The hub's "New session" waits for every project (`App.tsx:2029`). With one
  project down and its link retrying, it can now take up to 3 s each time. The
  plan's Notes already list this wait as debt; this makes it more visible.
- Design 1 and T2 in the Implementation still say an error ends the wait.

**Gate.** Seven touched test files: 65 pass, 0 fail. Typecheck and lint clean.
Not run: full `bun run check`, simulator gate, screenshots, a real iPhone. The
owner's live check is still open.

*— claude-opus-5-5, 2026-12-02*

## Appendix — history

### Repro scripts

In `.tentacle/tmp/mobile-offline-scope/`. Run `bun build.ts`, then
`bun out/repro.js relay|direct SIGINT|SIGKILL stop|fg|fg-nostop|drawer|drawer-nostop`.
Everything uses a throwaway home and config folder and a local relay. The
bundler step is only needed because this worktree has no mobile packages.

`daemon.ts`

```ts
// One project's daemon, as its own process. argv: root cwd relayUrl
import { loadConfig } from "../../worktrees/mobile-offline-scope/packages/config/src/index.ts";
import { startDaemon } from "../../worktrees/mobile-offline-scope/packages/cli/src/serve.ts";

const [root, cwd, relay] = process.argv.slice(2) as [string, string, string];
const config = await loadConfig({
  configDir: `${root}/config`,
  cwd,
  scaffold: false,
  env: { HOME: root, TENTACLE_MODEL_API_KEY: "k" },
});
const handle = await startDaemon(config, {
  host: "127.0.0.1",
  port: 0,
  relay: { flagUrl: relay },
  onNotice: (l) => console.error("notice", l),
  onAudit: (l) => console.error("audit", l),
  onError: (e) => console.error("error", e.message),
});
process.on("SIGINT", () => void handle.stop().then(() => process.exit(0)));
console.log(
  `READY ${JSON.stringify({ port: handle.port, relay: handle.relay?.address, id: handle.relay?.id })}`,
);
```

`build.ts`

```ts
// Bundle repro.ts with @tentacle/* resolved to THIS worktree's sources, then run it.
import { readFileSync } from "node:fs";
import { join } from "node:path";

const W = join(import.meta.dir, "../../worktrees/mobile-offline-scope/packages");
const result = await Bun.build({
  entrypoints: [join(import.meta.dir, "repro.ts")],
  outdir: join(import.meta.dir, "out"),
  target: "bun",
  plugins: [
    {
      name: "worktree",
      setup(build) {
        build.onResolve({ filter: /^@noble\// }, (args) => ({
          path: Bun.resolveSync(args.path, join(W, "transport/src")),
        }));
        build.onResolve({ filter: /^@tentacle\// }, (args) => {
          const [, name = "", ...rest] = args.path.split("/");
          const pkg = JSON.parse(readFileSync(join(W, name, "package.json"), "utf8"));
          const key = rest.length === 0 ? "." : `./${rest.join("/")}`;
          const entry = pkg.exports?.[key] ?? (key === "." ? (pkg.module ?? pkg.main) : undefined);
          const file =
            typeof entry === "string" ? entry : (entry?.bun ?? entry?.default ?? entry?.import);
          if (typeof file !== "string") throw new Error(`no export ${args.path}`);
          return { path: join(W, name, file) };
        });
      },
    },
  ],
});
console.log(result.success, result.logs.slice(0, 5).map(String));
```

`repro.ts`

```ts
// One relay, three daemon processes, three phone links; stop A, log every change.
// usage: bun repro.ts relay|direct SIGINT|SIGKILL
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { openComputer } from "../../worktrees/mobile-offline-scope/apps/mobile/src/connection.ts";
import { probeComputer } from "../../worktrees/mobile-offline-scope/apps/mobile/src/computer-rows.ts";
import { createLinkDiagnoser } from "../../worktrees/mobile-offline-scope/apps/mobile/src/link-diagnosis.ts";
import { createLinkRegistry } from "../../worktrees/mobile-offline-scope/apps/mobile/src/link-registry.ts";
import { probeRound, withObservation } from "../../worktrees/mobile-offline-scope/apps/mobile/src/probe-round.ts";
import { projectSections } from "../../worktrees/mobile-offline-scope/apps/mobile/src/project-rows.ts";
import { startRelay } from "../../worktrees/mobile-offline-scope/apps/relay/src/server.ts";
import { projectKey } from "../../worktrees/mobile-offline-scope/packages/agent/src/index.ts";
import { addDevice, readIdentity } from "../../worktrees/mobile-offline-scope/packages/daemon/src/index.ts";
import { encodeBase64Url } from "../../worktrees/mobile-offline-scope/packages/protocol/src/index.ts";
import { publicKeyOf, systemRandom } from "@tentacle/transport/noise";

const MODE = process.argv[2] ?? "relay";
const SIG = (process.argv[3] ?? "SIGINT") as NodeJS.Signals;
const root = mkdtempSync(join(import.meta.dir, "run-"));
mkdirSync(join(root, "config"), { recursive: true });
const relay = startRelay({ host: "127.0.0.1", port: 0 });
const relayUrl = `ws://127.0.0.1:${relay.port}`;
const t0 = Date.now();
const say = (m: string) => console.log(`${String(Date.now() - t0).padStart(6)} ${m}`);

const PhoneWS = class {
  readonly #ws: WebSocket;
  constructor(url: string, protocols?: string | string[]) {
    this.#ws = new WebSocket(url, { protocols } as never);
  }
  set binaryType(v: BinaryType) {
    this.#ws.binaryType = v as never;
  }
  get binaryType() {
    return this.#ws.binaryType;
  }
  get readyState() {
    return this.#ws.readyState;
  }
  get bufferedAmount() {
    return this.#ws.bufferedAmount;
  }
  addEventListener(t: string, l: never) {
    this.#ws.addEventListener(t, l);
  }
  removeEventListener(t: string, l: never) {
    this.#ws.removeEventListener(t, l);
  }
  send(d: never) {
    this.#ws.send(d);
  }
  close(c?: number, r?: string) {
    this.#ws.close(c, r);
  }
} as never;

// One device key PER PROJECT: the store refuses one key for two projects.
const keyOf = (n: string): Uint8Array => new Uint8Array(32).fill(n.charCodeAt(0));
process.on("exit", () => {
  // Never leave a daemon behind, whatever ended this script.
  for (const p of Object.values(procs) as { kill(s: string): void }[]) p.kill("SIGKILL");
});
const names = ["A", "B", "C"];
// biome-ignore lint/suspicious/noExplicitAny: throwaway
const procs: any = {};
// biome-ignore lint/suspicious/noExplicitAny: throwaway
const recs: any = {};
for (const n of names) {
  const cwd = join(root, n);
  mkdirSync(cwd);
  const p = Bun.spawn(["bun", join(import.meta.dir, "..", "daemon.ts"), root, cwd, relayUrl], {
    stdout: "pipe",
    stderr: "pipe",
    env: { PATH: process.env.PATH ?? "", HOME: root, TENTACLE_CONFIG_DIR: join(root, "config") },
  });
  procs[n] = p;
  void (async () => {
    const d = new TextDecoder();
    for await (const c of p.stderr) for (const l of d.decode(c).trim().split("\n")) say(`  [${n}] ${l}`);
  })();
  let out = "";
  const d = new TextDecoder();
  const r = p.stdout.getReader();
  while (!out.includes("\n")) {
    const { value, done } = await r.read();
    if (done) throw new Error(`daemon ${n} died: ${out}`);
    out += d.decode(value);
  }
  const info = JSON.parse(out.slice(out.indexOf("READY ") + 6));
  const added = addDevice(join(root, "config"), {
    publicKey: publicKeyOf(keyOf(n)),
    name: "iPhone",
    now: 2000,
    project: { key: projectKey(cwd), cwd },
  });
  if (!added.ok) throw new Error(added.reason);
  recs[n] = { info, cwd };
}
// biome-ignore lint/suspicious/noExplicitAny: throwaway
const ident = readIdentity(join(root, "config")) as any;
const pub = ident.identity?.publicKey ?? ident.publicKey;
const computerKey = typeof pub === "string" ? pub : encodeBase64Url(pub);
for (const n of names) {
  const { info, cwd } = recs[n];
  recs[n].stored = {
    id: `mac.${n}`,
    name: "Mac",
    computerId: "mac",
    project: { label: n, cwd },
    computerKey,
    deviceKey: encodeBase64Url(keyOf(n)),
    deviceName: "Mac",
    pairedAt: 1,
    addresses:
      MODE === "direct" ? [`ws://127.0.0.1:${info.port}/s/${info.id}/e2e`, info.relay] : [info.relay],
  };
}
for (let i = 0; i < 400 && relay.core.registeredCount < 3; i++) await Bun.sleep(25);
say(`relay registered=${relay.core.registeredCount}`);
const diags = new Map(names.map((n) => [`mac.${n}`, createLinkDiagnoser()]));
// biome-ignore lint/suspicious/noExplicitAny: throwaway
const diag = (id: string): any => diags.get(id);
// biome-ignore lint/suspicious/noExplicitAny: throwaway
const LINKS = createLinkRegistry<any>({
  open: async (id) => {
    const l = await openComputer(recs[id.slice(4)].stored, {
      WebSocket: PhoneWS,
      random: systemRandom,
      diagnosis: diag(id),
    });
    l.onStatus((s) => say(`LINK ${id} ${JSON.stringify(s)}`));
    return l;
  },
  close: (l) => l.close(),
});
// biome-ignore lint/suspicious/noExplicitAny: throwaway
const entries: any = names.map((n) => ({ id: `mac.${n}`, state: "paired", computer: recs[n].stored }));
const records = names.map((n) => ({
  id: `mac.${n}`,
  name: "Mac",
  computerId: "mac",
  project: { label: n, cwd: recs[n].cwd },
}));
// biome-ignore lint/suspicious/noExplicitAny: throwaway
let inputs: any;
let last = "";
const paint = (why: string) => {
  const s = projectSections(records, inputs?.observations ?? [], { now: Date.now() })[0];
  if (s === undefined) return;
  const line = `${s.status} | ${s.rows.map((r) => `${r.label}=${r.word}`).join(" ")}`;
  if (line !== last) {
    last = line;
    say(`SCREEN(${why}) ${line}`);
  }
};
// biome-ignore lint/suspicious/noExplicitAny: throwaway
const observe = async (e: any) => {
  const probe = await probeComputer(async () => {
    const l = await LINKS.get(e.id);
    const p = await l.client.sessionList({ limit: 20 });
    return [...(p.pinned ?? []), ...p.sessions];
  });
  return { probe, diagnosis: diag(e.id).current(), absent: diag(e.id).absent() };
};
const round = (why: string) =>
  probeRound(entries, observe, (id, o) => {
    if (!o.probe.ok) say(`PROBE ${id} failed: ${(o.probe.error as Error).message}`);
    inputs = withObservation(inputs, records, id, o);
    paint(`${why} ${id}`);
  });
await Promise.race([round("first"), Bun.sleep(20_000)]);
await Bun.sleep(1_500);
const SCENE = process.argv[4] ?? "stop"; // stop | fg | fg-nostop | drawer | drawer-nostop
if (SCENE !== "stop") {
  const { drawerComputers } = await import(
    "../../worktrees/mobile-offline-scope/apps/mobile/src/drawer-list.ts"
  );
  const { computerRows } = await import(
    "../../worktrees/mobile-offline-scope/apps/mobile/src/computer-rows.ts"
  );
  const nostop = SCENE.endsWith("-nostop");
  if (SCENE.startsWith("fg")) {
    // App backgrounded, (A stopped), app active again: App.tsx:3287 + :1371.
    const links = await Promise.all(entries.map((e: { id: string }) => LINKS.get(e.id)));
    for (const l of links) l.suspend();
    await Bun.sleep(500);
    if (!nostop) procs.A.kill(SIG);
    await Bun.sleep(1_000);
    say("=== app active again: resume every link, then the screen's one probe round");
    for (const l of links) l.resume();
    await round("foreground");
    say("round done; the app's next look is 15 s later unless something else asks");
    for (let i = 0; i < 8; i++) {
      await Bun.sleep(250);
      await round(`+${(i + 1) * 250}ms`);
    }
  } else {
    // A stopped; the drawer mounts fresh with rows=[] (App.tsx:1727) and links not dialled yet.
    if (!nostop) {
      procs.A.kill(SIG);
      await procs.A.exited;
    }
    await Promise.all(entries.map((e: { id: string }) => LINKS.release(e.id)));
    const show = (rows: never) =>
      drawerComputers(records, rows, "mac.B")
        .map((c: { id: string; tone: string; status: string }) => `${c.id}=${c.tone}/${c.status}`)
        .join(" ");
    const s = Date.now();
    say(`DRAWER opens: ${show([] as never)}`);
    // loadRows (App.tsx:1021): rows only when EVERY probe has landed.
    const observations = await probeRound(entries, observe, (id, o) =>
      say(`  probe ${id} ok=${o.probe.ok} at +${Date.now() - s}ms (not painted)`),
    );
    const rows = computerRows(
      records,
      observations.map((o) => o.probe),
      entries.map((e: { id: string }) => diag(e.id).current()),
    );
    say(`DRAWER +${Date.now() - s}ms: ${show(rows as never)}`);
  }
  process.exit(0);
}
say(`=== ${SIG} to A`);
const at = Date.now();
procs.A.kill(SIG);
procs.A.exited.then((c: number) => say(`A exited ${c} after ${Date.now() - at}ms`));
for (let i = 0; i < 24; i++) {
  void round("poll");
  await Bun.sleep(250);
}
say(`relay registered=${relay.core.registeredCount}`);
say("=== end");
for (const n of ["B", "C"]) procs[n].kill("SIGKILL");
relay.stop();
rmSync(root, { recursive: true, force: true });
process.exit(0);
```
