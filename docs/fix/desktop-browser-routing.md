# fix/desktop-browser-routing — the desktop may only look at a browser window; desktop on brings the browser tools

> **Status:** implementation (APPROVED — owner-delegated details, 2026-12-18)
> **Branch:** `fix/desktop-browser-routing`
> **Type:** fix · **Size:** S · **Blast:** cross-module · **Suited:** Sonnet executes; standard Review (fresh context preferred: it tightens a permission gate) + harness bench vs `main` before merge
> **Changelog:** `changelog.d/desktop-browser-routing.security.md`

## Context

*— claude-opus-5-5, 2026-12-18*

Source: `docs/eval/desktop-browser.md` §7.1/§7.2 #1, owner answers §7.4 (2026-12-17):
- **Q1 «sì»:** when the desktop finds a browser window it may only LOOK at it. With the Chrome extension connected, acting on it is refused with "use the browser tools". Without the extension (Safari, Chrome without it) every act is a hard ask, every time, never lent. Amendment 2 (browser = first contact, then lent) is revoked for browsers.
- ~~**Q2 «sì»:** desktop switched on + the extension installed → the `browser` group is on too, in the same session.~~ **Removed by `fix/desktop-browser-capability-groups` (owner 2026-12-23, «Si separali»):** the desktop and browser groups are independent (AGENTS §7).
- Also: fix the stale tool descriptions, and add a routing line to both groups' hint.
- Owner rule (core/cross-tool text): a harness bench vs `main` before merge.
- Q3 (turn taint) is NOT this slice (`feat/turn-taint`).

**The bug (eval conflict 1):** under auto-accept, one first-contact OK on "Google Chrome" lends the whole Chrome window to the desktop tools: the front tab, the address bar, `chrome://`, card and OTP fields. None of the browser classifier runs. Rule 5 does this on purpose today (`packages/core/src/desktop-lease.ts:334-346`: `window.browser === true && !lent` — a lent browser skips the rule).

**Conflict 2:** each group is OFF by default and switched separately (`packages/core/src/tool-groups.ts:77-94`), so a session with only `desktop` on drives web pages by pixels.

**Repro** (2026-12-18, at `3bbc465d3`, `.tentacle/tmp/desktop-browser-routing/repro.ts`, run with `bun` from the worktree):

```ts
import { decideDesktopAction } from "../../worktrees/desktop-browser-routing/packages/core/src/desktop-lease.ts";

const chrome = { app: "Google Chrome", id: "w1", title: "bank", browser: true as const };
const base = { sessionId: "s", turnId: "t", now: 1, neverCapture: [] as string[] };
const auto = { ...base, auto: true as const, grants: { apps: ["Google Chrome"] } };
for (const op of ["observe", "type", "mouse", "keys", "focus", "close"] as const) {
  console.log(op, "auto+granted:", JSON.stringify(decideDesktopAction(null, { op, window: chrome }, auto)));
}
console.log("type, no auto:", JSON.stringify(decideDesktopAction(null, { op: "type", window: chrome }, base)));
```

```
observe auto+granted: {"verdict":"grant"}
type auto+granted: {"verdict":"grant"}
mouse auto+granted: {"verdict":"grant"}
keys auto+granted: {"verdict":"grant"}
focus auto+granted: {"verdict":"grant"}
close auto+granted: {"verdict":"run","once":true}
type, no auto: {"verdict":"ask","hard":true,"reason":"use the browser tools","grants":false}
```

Every act on a granted Chrome window is lent (`grant`) or run (`close`). After the fix: `type/mouse/keys/focus/close` → `refuse` with the extension connected, else a hard ask with no `remember` and `grants: false`. `observe` stays as it is.

## Implementation

*— claude-opus-5-5, 2026-12-18*

**APPROVED** (the owner delegated the details; every choice below tightens or keeps a gate, none weakens an AGENTS §7 trust rule).

### Load-bearing assumption

**Every window-scoped desktop act reaches `decideDesktopAction` with the window's `browser` flag, through ONE function, `targetOf`.**
- `targetOf` builds the window with `asWindow` (`packages/tools/src/desktop.ts:1494`), which sets `browser: true` when any of its names is a browser (`:1425`).
- It then calls `decideDesktopAction` and returns early on `refuse` (`:1506-1509`).
- Its callers are every window tool: shot and tree (`observe`, `:1919,1997`), type (`:2052`), keys (`:2099`), mouse (`:2183`), do (`:2493`), focus (`:2636`), close (`:2745`).
- `desktop_do` already refuses a browser window before deciding (`:2503`).

So one new fact computed in `targetOf` plus one rule change in the pure module covers every path.

### Preconditions

- **Rule order is the safety property** (`desktop-lease.ts:248`). Rule 3 (`HARD_REASONS`, `:283-328`) runs BEFORE rule 5, so `close` on a browser window never reaches rule 5 today. Under auto it is lent after a first contact (`:319-327`; repro line `close`). The new browser rule must sit before rule 3 for `close`.
- **`observe` on a browser** is already a hard ask with `grants: false` without auto (`:345`). Under auto it is a first contact, then lent (`:337-344`). Q1 keeps observing allowed, so `observe` keeps exactly this.
- **Which browsers the extension can drive:** macOS, Chrome only (`packages/cli/src/browser-install.ts:153-158`). Windows: Chrome and Chromium (`packages/cli/src/browser-install-win.ts:12-15`). The desktop helper exists only for macOS and Windows (`native/desktop-mac`, `native/desktop-win`), so Linux's wider list (`browser-install.ts:135-150`) never meets the desktop tools.
- **"Extension connected" signal:**
  - The daemon's browser link is lazy. It dials the hub only on a call (`packages/cli/src/serve.ts:768-770`, `worker.ts:487-490`). So `BrowserLink.status()` (`packages/cli/src/browser-link.ts:43-51`) is `idle` until a browser tool ran, and cannot be the signal alone.
  - The hub socket answering IS "connected" (`packages/browser/src/link-state.ts:18-24`). `probeHub` dials it (`packages/cli/src/browser-host.ts:177-181`); `probeSocket` has no timeout (`:144-153`).
- **"Extension installed" signal:** `browserOffer(...)` returns `offered` iff the native host is installed (`packages/cli/src/browser-status.ts:43-56`). The browser group is registered only then (`worker.ts:293-296`, `serve.ts:1089`). In a session, `HostedSession.browserAvailable` is "port AND group registered" (`packages/daemon/src/hosted-session.ts:4928-4930`). A pod daemon never has either (AGENTS §7 "a pod is not trusted").
- **Build-time defaults:** `wiring.ts:1701-1702` merge `browserDefaultOff` / `desktopDefaultOff`. Each is `[]` when `tools.enabled` names its group (`tool-groups.ts:77-94`). `tools.enabled` is turned into disabled tools by `disabledToolsOf` (`packages/config/src/tool-groups.ts:31-54`).
- **Runtime switch:** `HostedSession.setCapability` applies ONE op through the pure `applyCapabilityOp`, then sets the agent's state, logs the whole state once and emits once (`hosted-session.ts:5004-5056`; `packages/core/src/capabilities.ts:122-145`, "a group is ONE op").
- **Hint:** `renderToolGroupsHint` emits one line per default-off group that is on (`packages/agent/src/tool-groups-hint.ts:11-26`).
- **Stale text:**
  - `desktop_shot` says "Asks the user every time" (`desktop.ts:1904`). Rule 7 runs a covered observe unasked (`desktop-lease.ts:381-389`).
  - `desktop_type` says a browser window "is asked every time" (`desktop.ts:2018`). Under auto it is lent today, and after this fix it is refused or asked.
  - `DESKTOP_AUTO_ON` (`desktop.ts:166-167`) does not list browsers among the exceptions.
  - `desktop_tree` (`:1980`) no longer says "every time". The eval's `:1453` citation is stale, so there is no change there.

### Design

**Orchestrator decisions** (each the recommended option; owner-delegated):

- **D1 — the routing rule, in the pure module.** `DesktopAction` gains `browserTools?: true`: "the browser tools can act on this window's browser right now". Rule 5 is rewritten and moved to run right after rule 1 (neverCapture still wins), before rule 2:
  - `window.browser === true` and op ∈ {`type`, `keys`, `mouse`, `focus`, `close`}:
    - with `browserTools` → `{ verdict: "refuse", reason: "use the browser tools (browser_*): the desktop may only look at a browser window" }`;
    - without → `{ verdict: "ask", hard: true, reason: firstContact-style "a page in <app> — the browser tools cannot reach it", grants: false }`. There is **no `remember`, auto or not, and `lent` is ignored**, so it is asked every time.
  - `window.browser === true` and op `observe` → exactly today's rule 5 (unchanged lines `:336-346`).
  - The hard-chord rule 6b can no longer see a browser window. Rule 5b (terminal) and the rest are unchanged.
- **D2 — which windows get `browserTools`.** A pure `isExtensionBrowserApp(app)` in `packages/tools/src/desktop-wire.ts`, beside `isBrowserApp` (`:777-823`). It matches "Google Chrome", "Chrome", the `chrome` exe stem, and "Chromium"/`chromium`, using the same `desktopAppKey` form. Safari, Firefox, Edge, Arc, Brave and Canary → not reachable → hard ask (Q1 «Safari … chiede ogni volta»).
  - Accepted limit: another Chrome profile without the extension shares the app name. It is refused, which is stricter, not looser. Debt below.
- **D3 — the "connected" signal, injected.** `DesktopToolsetOptions.browserLinked?: () => Promise<boolean>`. In `targetOf`, only when the window is a browser AND an extension browser AND the op is an act, await it and set `action.browserTools`. Absent, false, thrown or late → no flag → hard ask, never lent (a fail-safe direction: an error never yields a lend).
  - The host's implementation is a new exported `browserLinked(link, probe, timeoutMs = 300)` in `packages/cli/src/browser-link.ts`: `link.status().state === "connected"` short-circuits; else `probeHub(configDir)` raced against the timeout, false on reject.
  - Wired in `desktopToolsetOf` (`packages/cli/src/desktop-link.ts:109-188`) as a new `input.browserLinked`, passed by `serve.ts:784` and `worker.ts:529` from their existing `browserLink`.
- **D4 — Q2 coupling, both moments.** *(Removed by `fix/desktop-browser-capability-groups`, 2026-12-23: `withDesktopCoupling` and `browserDefaultOff`'s `desktopOn` no longer exist.)*
  - **(a) Build:** `browserDefaultOff(enabled, desktopOn = false)` in `packages/core/src/tool-groups.ts:77`. It returns `[]` also when `desktopOn && enabled.desktop === true` and `browser` is NOT named in `enabled` (an explicit `tools.enabled.browser: false` still wins through `disabledToolsOf`). `wiring.ts:1701` passes `desktopOn = options.desktop !== undefined`. `options.browser` is only set when the extension is installed (`worker.ts:296`, `serve.ts:1089`), so "installed" is already the guard.
  - **(b) Runtime:** a pure `withDesktopCoupling(prev, next, op, browserAvailable)` in `packages/core/src/capabilities.ts`. When `op` is `{kind:"tool", name:"desktop", enabled:true}`, `browserAvailable` is true and `next !== prev`, it returns `applyCapabilityOp(next, {kind:"tool", name:"browser", enabled:true})`; else `next`. `setCapability` calls it right after `applyCapabilityOp` (`hosted-session.ts:5012`). It is still ONE state change, one log entry, one emit.
  - Switching desktop OFF does not touch browser: browser may have been on by itself.
  - Only the group op couples. A single desktop tool switched on is not "turning on the desktop".
- **D5 — hint lines.** In `tool-groups-hint.ts` a per-group suffix (a static map, pure):
  - `desktop` line, browser group ON: «Web pages: use the browser tools; the desktop tools may only look at a browser window.»
  - `desktop` line, browser OFF or not registered: «A browser window: look only; acting on its page asks the person every time.»
  - `browser` line: «Act on web pages with these, never with desktop clicks or typing.»
- **D6 — descriptions** (`desktop.ts`):
  - `desktop_shot` `:1904`: replace "Asks the user every time" with what rules 7–9 do: asks unless a lease covers the window (under auto-accept, once per app per session).
  - `desktop_type` `:2018`: replace the browser clause with: "a browser window is for the browser tools: refused while they are linked, else asked every time".
  - `DESKTOP_AUTO_ON` `:166-167`: add "a browser window" to the never-lent exceptions.
- **D7 — changelog category `security`:** it closes a permission bypass.

**No protocol, persistence or broker change.** The asks still go through the session's ONE broker via the unchanged `gate` (`desktop.ts:1511-1513`). No `protocol.d/` note.

**Journey test:** not needed (AGENTS §8). The change is daemon-side gating plus one daemon switch; no new cross-client path. The phone/TUI see the existing `capabilities` update (`hosted-session.ts:5042-5046`).

### Files

1. `packages/core/src/desktop-lease.ts`: `DesktopAction.browserTools`; the new browser rule (D1).
2. `packages/core/src/tool-groups.ts`: `browserDefaultOff(enabled, desktopOn)` (D4a).
3. `packages/core/src/capabilities.ts`: `withDesktopCoupling` (D4b), exported from `@tentacle/core`.
4. `packages/tools/src/desktop-wire.ts`: `isExtensionBrowserApp` (D2).
5. `packages/tools/src/desktop.ts`: the `browserLinked` option; `targetOf` sets `browserTools`; descriptions (D3, D6).
6. `packages/daemon/src/hosted-session.ts`: one call in `setCapability` (D4b).
7. `packages/agent/src/tool-groups-hint.ts`: routing suffixes (D5).
8. `packages/cli/src/browser-link.ts`: `browserLinked(...)`; `desktop-link.ts`, `serve.ts`, `worker.ts`: thread it; `wiring.ts:1701`: pass `desktopOn` (D3, D4a).
9. `changelog.d/desktop-browser-routing.security.md`.

### Failure modes

| Case | Result |
|---|---|
| Hub probe hangs | 300 ms race → false → hard ask (never a lend, never a refuse on a guess) |
| Hub probe errors | same as a hang |
| Extension disconnects between the check and the act | The refusal tells the model to use `browser_*`. Those then report the link down, and the model can retry on the desktop: a hard ask. It converges with no lend. |
| Extension connects mid-turn | the next act sees it and refuses |
| A Chrome window with a non-extension profile | refused (stricter). Debt: needs per-profile detection. |
| An observe grant under auto put "Google Chrome" in `grants.apps` | ignored for acts: the browser rule runs before `lent` matters (D1). Test T2. |
| A live implicit lease on a Chrome window (from an observe under auto) | acts never reach rule 7: the browser rule runs first. Test T2. |
| neverCapture'd browser | rule 1 still wins (stays first) |
| `desktop` toggled on with no extension installed | `browserAvailable` false → no coupling |
| Coupling would exceed `MAX_DISABLED_CAPABILITIES` | cannot happen: it only removes names |
| A `serve` reload | capabilities are restored from the log; coupling is not replayed (the state already contains its effect) |
| A client previewing a pending op (`packages/client/src/pending-capabilities.ts:75-88`) | does not show the coupled browser until the daemon's echo; converges on the echo (F4) |
| A pod | no browser link, no desktop: untouched |

### Tests

Red before green. Each test must fail on `3bbc465d3` on its assertion.

- **T1** `packages/core/test/desktop-lease.test.ts`: replace the test at `:1002-1017` ("then is lent like any app"). Under auto with `grants.apps: ["chrome"]` and `browserTools`, `type`/`mouse`/`keys`/`focus`/`close` on `chrome` → `refuse`, and the reason contains "use the browser tools". RED today: `grant` / `run once`.
- **T2** same file: without `browserTools`, under auto with Chrome granted AND a live lease on that Chrome window → each act is `ask`, `hard: true`, `grants: false`, no `remember`. Asked again on a second call. RED today: `grant` / `run`.
- **T3** without auto, with `browserTools` → `refuse` (RED today: ask).
- **T4** guard, green both: `observe` on Chrome is unchanged (non-auto hard ask; auto first contact with `remember: "app"`, then `grant`). neverCapture still beats the browser rule.
- **T5** `packages/tools/test/desktop.test.ts`, next to `:449`, with its fake backend and broker spy:
  - `browserLinked: async () => true`, `desktop_mouse` on a "Google Chrome" window → `not done: use the browser tools…` and ZERO asks raised;
  - `async () => false` → one ask per call, under auto too;
  - a "Safari" window with `true` → an ask, not a refusal;
  - `browserLinked` rejecting → an ask.
- **T6** `packages/cli/test` (new or beside the `browser-link` tests): `browserLinked` with a link `connected` → true with no probe call; with a probe never resolving → false within the timeout (small timeout injected); with a probe rejecting → false.
- **T7** `packages/core/test` (tool-groups): `browserDefaultOff({desktop: true}, true)` → `[]`; `({desktop: true, browser: false}, true)` → the explicit false still disables browser via `disabledToolsOf`; `({desktop: true}, false)` → default-off; `({}, true)` → default-off.
- **T8** `packages/daemon/test/browser-switches.test.ts` pattern:
  - `setCapability({kind:"tool", name:"desktop", enabled:true})` on a session with a browser port → the emitted `capabilities` has no browser tool disabled, and exactly ONE emit;
  - on a session without the port → browser stays off;
  - desktop OFF → browser unchanged.
- **T9** `packages/agent/test/tool-groups-hint.test.ts`: the desktop line carries the browser-tools routing only when the browser group is on, and the other wording when it is off. The browser line carries its suffix.
- **T10** `packages/tools/test/desktop.test.ts`:
  - the `desktop_shot` description no longer contains "every time";
  - the `desktop_type` description routes browsers to the browser tools;
  - `DESKTOP_AUTO_ON` names a browser window.
- **Mutation** (§9): move the new browser rule after the `lent` check, or drop the `close` op from its set → T1/T2 go red. Make `browserLinked` errors resolve true → T5/T6 go red.

**Validation before merge:**
- `bun run check` green against the lint baseline.
- **Harness bench vs `main`** (owner rule for core/cross-tool text: the hint and the description changes). Run by the orchestrator on the bench host, never on the owner's Chrome or daemon (eval §1.2 standing rule); the result goes in Execution.
- Live use is exempt (a gating fix, no new user journey). A manual check on the second Mac with Chrome for Testing is welcome: an act on the Chrome window refused while the extension is linked.

**Debt (deliberately left):**
- Per-profile Chrome detection.
- `desktop_close`'s description says "asked EVERY time", but under auto a non-browser close is lent after a first contact (`desktop-lease.ts:317-327`). This is stale for non-browsers and out of this slice.
- `chrome://` and password-manager origins → `feat/never-capture-origins`.
- Taint → `feat/turn-taint`.

## Execution

*— claude-sonnet-4-5, 2026-12-18*

**Load-bearing check (first, per the brief).** Confirmed: all eight window tools call
`targetOf` (`packages/tools/src/desktop.ts:1919,1997,2052,2099,2183,2493,2636,2745` — line
numbers drifted from the plan's, the calls are the same set), and the other
`decideDesktopAction` sites (`:1859` windows list, `:2707`, `:2782` clipboard/launch) carry
no window. Re-ran the Context repro on `76dacabbf` in
`.tentacle/tmp/desktop-browser-routing/repro.ts`: every act on a granted Chrome window was
`grant`/`run once` (bug present).

**As built, in order.**

1. `packages/core/src/desktop-lease.ts` — `DesktopAction.browserTools?: true`; exported
   `BROWSER_ACT_OPS` (one truth, the tool consults it) and rule **1b** after neverCapture:
   an act on a browser window is `refuse` with `browserTools`, else `hard` ask, `grants:
   false`, **no `remember`**, `lent` never consulted. Rule 5 now covers `observe` only.
2. `packages/core/src/tool-groups.ts` — `browserDefaultOff(enabled, desktopOn = false)`.
   `packages/cli/src/wiring.ts:1703` passes `options.desktop !== undefined`.
3. `packages/core/src/capabilities.ts` — `withDesktopCoupling(prev, next, op,
   browserAvailable)`; re-exported through `packages/agent/src/capabilities.ts` (the
   daemon's import surface); called in `hosted-session.ts:5013`.
4. `packages/tools/src/desktop-wire.ts` — `isExtensionBrowserApp` (Chrome/Chromium, exe
   stems; never Safari/Edge/Brave/Arc/Canary).
5. `packages/tools/src/desktop.ts` — `browserLinked?` option; `browserToolsNow` in
   `targetOf` (Chrome + act + link up; throw/false/absent → no flag); descriptions:
   `desktop_shot` no longer says "every time", `desktop_type` routes a browser window to
   the browser tools, `DESKTOP_AUTO_ON` (now exported) names a browser window.
6. `packages/daemon/src/hosted-session.ts` — the coupling call (one state, one log entry,
   one emit).
7. `packages/agent/src/tool-groups-hint.ts` — `routingOf`: the browser line's suffix, and
   the desktop line's two wordings (promises the browser tools only when that group is on).
8. `packages/cli/src/browser-link.ts` — `browserLinked(link, probe, timeoutMs = 300)` (status
   short-circuit, probe raced, throw → false); `desktop-link.ts` threads it; `serve.ts` and
   `worker.ts` pass `() => browserLinked(link, () => probeHub(config.configDir))`.
9. `changelog.d/desktop-browser-routing.security.md`.

**Repro after** (same script):

```
observing/acting with grants: type|mouse|keys|focus|close → ask, hard, reason "a page in
Google Chrome — the browser tools cannot reach it", grants:false (no remember);
observe → grant (unchanged); act with browserTools → refuse "use the browser tools
(browser_*): the desktop may only look at a browser window".
```

**Drift from the Implementation (each small, none weakens a gate).**

- T6: `browserLinked`'s `probe` is `() => Promise<boolean>` (the host closes over
  `configDir`) instead of `probeHub(configDir)` — same signal, trivially injectable.
- `BROWSER_ACT_OPS` is exported from core so `targetOf` and the rule share one set (the
  plan left the op set implicit in the rule).
- T7 lives in `packages/config/test/tool-groups.test.ts` — the existing home of the
  `browserDefaultOff` cases; no new core test file.
- T5 also needed `browserLinked`/`auto` in `desktop.test.ts`'s `build` rig; `DESKTOP_AUTO_ON`
  was exported for T10.
- Two existing tests in `desktop-lease.test.ts` were updated to the new reasons (rule 5's
  act case now reads `pageAsk`, and observe is the op that keeps rule 5's wording) — they
  asserted the old lend/ask behaviour, i.e. the bug.

**Tests.** Red before green: T1–T4 (`desktop-lease.test.ts`, red: `grant`/`run`/`ask`),
T7 (red: 12 browser tools still disabled), T8-C1 (red: no emit), T9 (red: no routing line),
T5/T10 (red: an act proceeded/asked), T6 (red: not exported). Guards green both: T2's
`grants:false`, T4's observe + neverCapture, C2–C4. Mutation checks (all reverted):
rule disabled → 3 red; `close` dropped from the set → 2 red; probe/`browserLinked` errors
resolve true → 1 + 1 red; coupling no-op → 2 red; `desktopOn` ignored → 1 red; hint always
browser wording → 1 red; `isExtensionBrowserApp = isBrowserApp` → 1 red. Touched files:
**191 pass, 0 fail**; `biome check` on the 20 changed files: clean.

**Gate:** not run here (the orchestrator runs `bun run check`). No schema, protocol or
persistence change → no `protocol.json` regeneration, no `protocol.d/` note. The
**harness bench vs `main`** (owner rule) is the orchestrator's, on the bench host — not run
here. Live use exempt (a gating fix, no new journey); a manual check on the second Mac with
Chrome for Testing is welcome.


## Review

*— claude-opus-5-5, 2026-12-18* (fresh context; same family as the planner, different from the executor)

**Verdict: APPROVE-WITH-NITS.** No HIGH/MEDIUM findings.

- **Gate (narrow):** the 7 touched test files are 191 pass / 0 fail; `bun run lint` is clean; `bun run typecheck` is clean. The full `bun run test` was not run here.
- **Mutation (each one reverted; `git status` clean afterwards):**
  - dropping `close` from `BROWSER_ACT_OPS` → the T1/T2 lease tests fail;
  - `browserLinked` treating a probe reject as `true` → the "probe that throws" test fails;
  - removing the Q2 coupling → C1 and C3 fail.
- **Premises checked:**
  - Every window act goes through `targetOf` (`desktop.ts:1542`). The other `decideDesktopAction` sites (list_windows, launch, clipboard) are not window acts.
  - `desktop_do` refuses a browser window before deciding (`:2536`).
  - `gate` never remembers an ask that has no `remember` (`:1389`).
  - A hub that answers means `connected` (`link-state.ts:23`).
- **Attacks tried:**
  1. An auto-accept grant or a live lease on Chrome: rule 1b runs before `lent` and before rule 7. It holds.
  2. A probe that hangs or throws: the result is false, so the act is a hard ask and never a lend. It holds.
  3. Coupling on desktop OFF, on a no-op, or with no browser port: no coupling in any of them. It holds.
  4. Privacy grep of the diff (paths, IPs, hosts): nothing found.
- **Nit (low):** if the browser group is OFF in the session but the extension is linked, a desktop act on Chrome is refused with "use browser_*", which this session cannot use. The desktop hint then says "asks every time", which is wrong in that case. It is safe (stricter), but the model hits a dead end.
- **Executor:** followed the plan closely, with no drift that matters.
