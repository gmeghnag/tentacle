# fix/desktop-app-grant-repeat — a stop on one app voids every app's grant; «Allow once» hides the session scope

> **Status:** implementation (APPROVED)
> **Branch:** `fix/desktop-app-grant-repeat`
> **Size:** M · **Blast:** load-bearing (the desktop ask path; a person's stop is a safety control) · **Suited:** Opus plan + mandatory fresh-context review, Sonnet exec
> **Changelog:** `changelog.d/desktop-app-grant-repeat.fixed.md`

## Context

*— claude-opus-5-5, 2026-12-07*

Owner report 2026-12-07 ~11:50 (TUI on a `serve` daemon session, auto-accept ON, the phone also
attached, an OpenAI-compatible local model): «mi chiede in continuazione l'approvazione? non c'era
auto mode?». The screenshot shows «Let tentacle control “Google Chrome” · 6397 for this session?»
with Allow once / Deny / No, let's talk. Before it, the agent had opened a Safari window itself, hit
stale window ids («no such window»), and one `desktop_keys` came back «stopped by the user (the
window lost focus)».

By design (docs/feat/desktop-auto-accept.md, owner amendment 1, ~line 423) the grant is per
**session × app**: one ask per app, then lent «for as long as auto-accept stays on»; asked again only
after a restart, a new session, auto-accept off, or «a person's stop **on that app**». Two passes of
static reading found nothing, so this task went empirical (AGENTS §0).

**What the repro shows (three findings):**

1. **BUG — a stop on ONE app voids EVERY app's grant.** After a person's stop, the rest of that turn
   is not lent (D5, correct) — but `decisionCtx` takes the not-lent branch and calls
   `forgetGrants(sessionId)` (`packages/tools/src/desktop.ts:514-525`), which deletes the whole
   session's grant set (`packages/tools/src/desktop-leases.ts:216-218`). The stop itself had already
   dropped only the stopped app (`desktop-leases.ts:410-413` → `dropApp` `:497-501`). Result: the
   next turn re-asks every app, not only the stopped one — contradicts amend. 1.
2. **CAUSE OF «continuously» — the focus-lost stop is not a person.** The helper checks focus BEFORE
   typing: if the target window is not frontmost it calls `stopAll(focusLost)` and fails the op
   `stopped` «the window lost the focus» (`native/desktop-mac/Sources/TentacleDesktop/main.swift:282-297`);
   TS counts that as a person's stop (`desktop-leases.ts:99`, and `act` closes the lease as `"stop"`
   on any `stopped` error, `desktop.ts:1212-1226`). In the report the model itself opened a Safari
   window (which took the focus), then sent keys to Chrome → «stop» → Chrome's grant dropped (and,
   via finding 1, Safari's too) → every next turn asks again. Fixing finding 1 removes the
   collateral re-asks; the focus-lost classification itself is a safety-semantics change → **Owner
   question Q1**, out of this task's approved scope.
3. **Minor — `launch` by bundle id is a different key than the window's app.** `launch
   com.google.Chrome` remembers `com.google.chrome`; its window reports `Google Chrome` → a second
   ask for the same app (`desktop.ts:977`, `core/src/desktop-lease.ts:427-429`). The helper's
   `launch` reply carries no app name (`desktop.ts:1716-1731`), so a TS-only fix cannot map it. One
   extra ask, not a loop → debt, not fixed here.

**Paths checked and found as designed** (brief's (a)–(e)):
- (a) same app, a second window, a new id in the next turn → one ask total (repro A, green).
- (c) two attachments re-sending `set_auto_accept(true)`: `setAutoAccept` moves the epoch only when
  the VALUE changes (`packages/daemon/src/hosted-session.ts:4377-4398`), pinned by
  `packages/daemon/test/desktop-auto-accept.test.ts` T12 (~263). No client sends it on attach (only
  `remote-session.ts:487` via the person's toggle).
- (d) app key: `appKey` is `trim().toLowerCase()` on both the record (`desktop-leases.ts:205`) and the
  decision (`desktop-lease.ts:417-423`), both fed `window.app` — consistent except finding 3.
- (e) «Allow once» on a `remember:"app"` ask: TUI → `{ allowed: true, scope: "once" }`
  (`packages/tui/src/permission-ui.ts:421`), daemon option `allow_once`
  (`packages/daemon/src/permission-map.ts:56`); `gate` remembers on ANY `answer.allowed`
  (`desktop.ts:973-978`). Repro A answers exactly `{ allowed: true }` and gets one ask.
- **Wording:** the title says «…for this session?» while the approving option says «Allow once»
  (TUI `permission-ui.ts:421`, daemon `permission-map.ts:56`, phone
  `apps/mobile/src/permission-sheet.ts:375`). Under auto-accept that approval DOES cover the session;
  amend. 1 specifies the options as «Deny · Allow». Misleading → fixed here.

**Repro** (2026-12-07, branch at `ac9f15c2`; `.tentacle/tmp/desktop-app-grant-repeat/repro.test.ts`,
run from the worktree with `bun test ../../tmp/desktop-app-grant-repeat/repro.test.ts`):

```ts
// Repro for fix/desktop-app-grant-repeat — the toolset's own ask path, fake helper.
import { expect, test } from "bun:test";
import type { PermissionRequest, PermissionRequester, ToolContext } from "@tentacle/core";
import { DesktopLeases } from "<worktree>/packages/tools/src/desktop-leases.ts";
import { DesktopHelperError } from "<worktree>/packages/tools/src/desktop-wire.ts";
import { createDesktopToolset } from "<worktree>/packages/tools/src/desktop.ts";

const bounds = { x: 0, y: 0, w: 800, h: 600 };
const win = (id: string, app: string, title = `${app} — ${id}`) =>
  ({ id, app, title, bounds, focused: true, minimized: false });

function rig(windows: () => unknown[]) {
  const asked: PermissionRequest[] = [];
  let inputError: unknown;
  let n = 0;
  const backend = {
    call: async (op: string) => {
      if (op === "windows") return { windows: windows(), displays: [] };
      if (op === "input" && inputError !== undefined) { const e = inputError; inputError = undefined; throw e; }
      return {};
    },
    now: () => 0,
  };
  // «Allow once»: allowed, no lease choice (what the screenshot offered).
  const ask: PermissionRequester = async (req) => { asked.push(req); return { allowed: true } as never; };
  const leases = new DesktopLeases({ now: () => 0, arm: () => backend.call("arm") as never,
    disarm: () => {}, token: () => `tok-${++n}`, schedule: () => 1, unschedule: () => {} });
  const set = createDesktopToolset({ backend: backend as never, neverCapture: [], leases,
    actions: true, now: () => 0, textNet: (t) => t });
  const tools = set.tools({ maxEdge: 1568, maxImageBytes: 5_000_000, ask, auto: () => true, autoEpoch: () => 1 });
  const by = (name: string) => tools.find((t) => t.name === name) as never as
    { execute: (i: unknown, c: ToolContext) => Promise<{ isError?: boolean; content?: unknown }> };
  const ctx = (turnId: string) => ({ sessionId: "s", signal: new AbortController().signal,
    env: {}, toolCallId: "c", turnId }) as unknown as ToolContext;
  return { asked, leases, by, ctx, failNextInput: (e: unknown) => { inputError = e; } };
}

test("A: same app, a second window and a new id — one ask", async () => {
  let list = [win("6397", "Google Chrome"), win("7000", "Google Chrome")];
  const r = rig(() => list);
  const type = r.by("desktop_type");
  await type.execute({ window: "6397", text: "a" }, r.ctx("t1"));
  await type.execute({ window: "7000", text: "b" }, r.ctx("t1"));
  list = [win("8000", "Google Chrome")];
  await type.execute({ window: "8000", text: "c" }, r.ctx("t2"));
  console.log("A asks:", r.asked.map((a) => a.title));
  expect(r.asked.length).toBe(1);
});

test("B: focus lost on Chrome (helper `stopped`) — what asks again", async () => {
  const r = rig(() => [win("6397", "Google Chrome"), win("25532", "Safari")]);
  const type = r.by("desktop_type");
  await type.execute({ window: "25532", text: "s" }, r.ctx("t1")); // Safari granted
  await type.execute({ window: "6397", text: "c" }, r.ctx("t1")); // Chrome granted
  console.log("B grants after 2 OKs:", r.leases.grantView("s"));
  r.failNextInput(new DesktopHelperError("stopped", "the window lost the focus"));
  const failed = await type.execute({ window: "6397", text: "c2" }, r.ctx("t1"));
  console.log("B failed:", failed.content, "| revoked t1:", r.leases.isRevoked("s", "t1"), "| grants:", r.leases.grantView("s"));
  const before = r.asked.length;
  await type.execute({ window: "25532", text: "s2" }, r.ctx("t1"));
  console.log("B same turn, Safari:", r.asked.slice(before).map((a) => a.title));
  r.leases.turnFinished("s", "t1");
  const mid = r.asked.length;
  await type.execute({ window: "25532", text: "s3" }, r.ctx("t2"));
  await type.execute({ window: "6397", text: "c3" }, r.ctx("t2"));
  console.log("B next turn:", r.asked.slice(mid).map((a) => a.title));
  // Design (amend. 1): only Chrome — the stopped app — is asked again next turn.
  expect(r.asked.slice(mid).map((a) => a.title)).toEqual(["Let tentacle control “Google Chrome” for this session?"]);
});

test("D: launch by bundle id, then its window by name", async () => {
  const r = rig(() => [win("6397", "Google Chrome")]);
  await r.by("desktop_launch").execute({ app: "com.google.Chrome" }, r.ctx("t1"));
  await r.by("desktop_type").execute({ window: "6397", text: "x" }, r.ctx("t1"));
  console.log("D asks:", r.asked.map((a) => a.title));
  expect(r.asked.length).toBe(1);
});
```

Output (excerpt, call stacks trimmed):

```
A asks: [ "Let tentacle control “Google Chrome” for this session?" ]
B grants after 2 OKs: { apps: [ "safari", "google chrome" ] }
B failed: not done: stopped by the user (the window lost the focus) | revoked t1: true | grants: { apps: [ "safari" ] }
B same turn, Safari: [ "Type into “Safari — 25532” — asked every time: use the browser tools" ]
B next turn: [ "Let tentacle control “Safari” for this session?",
  "Let tentacle control “Google Chrome” for this session?" ]
error: expect(received).toEqual(expected)
+   "Let tentacle control “Safari” for this session?",
(fail) B: focus lost on Chrome (helper `stopped`) — what asks again
D asks: [ "Let tentacle control “com.google.Chrome” for this session?",
  "Let tentacle control “Google Chrome” for this session?" ]
(fail) D: launch by bundle id, then its window by name
 1 pass
 2 fail
```

B is the bug (finding 1): right after the stop the store still holds Safari; the first not-lent
decision in the revoked turn wipes it. D is finding 3 (debt).

## Implementation

*— claude-opus-5-5, 2026-12-07*

**APPROVED** (owner delegated the details; orchestrator decisions below). Q1 is NOT in scope.

### Load-bearing assumption

The per-session grants need no wipe when the switch is off: they are only CONSULTED when the
decision is lent (`desktop.ts:535-536` passes `grants` only under `auto`), and any off→on move of the
switch voids them through the epoch (`noteEpoch`, `desktop-leases.ts:228-239`, called on every
decision at `desktop.ts:511`; the daemon bumps the epoch on every value change,
`hosted-session.ts:4379-4381`). So narrowing the wipe to «switch not lending» (instead of «turn not
lent») keeps every documented ask and drops only the over-broad one.

### Preconditions

- A person's stop already drops the stopped app and revokes the turn: `close` → `revoke` + `dropApp`
  (`desktop-leases.ts:408-413`); a one-shot's stop, the same (`:455-461`).
- In the revoked turn nothing is lent and no approval remembers: `auto` is false
  (`desktop.ts:514-518`), so the decision carries no `remember` (`core/src/desktop-lease.ts:405-411`,
  rule 9 adds `remember` only under `auto`) and `gate` remembers only `askable.remember`
  (`desktop.ts:976-978`). D5 («not re-granted in the same turn») therefore holds without the wipe.
- The revocation dies with the turn (`desktop-leases.ts:423-436`): the next turn is lent again.
- The daemon's options are built in ONE place for every surface (in-process worker included — TUI
  always over RPC, AGENTS §7): `permissionOptions` (`daemon/src/permission-map.ts:54-67`), and the
  client rebuilds the request flags from the OFFERED options (`client/src/permission-router.ts:209-220`).

### Design

**D1 — wipe the grants only when the switch is not lending.** In `decisionCtx`
(`desktop.ts:512-525`) split the two reasons:

```ts
const lendable = store !== undefined && turnId !== "" && limits?.auto?.(turnId) === true;
const auto = lendable && !store.isRevoked(ctx.sessionId, turnId);
if (!auto) store?.endImplicit(ctx.sessionId);   // unchanged: no lent lease outlives a not-lent decision
if (!lendable) store?.forgetGrants(ctx.sessionId); // only the switch (or a non-owner turn) voids grants
```

A revoked turn keeps the OTHER apps' grants (the stopped app was already dropped by `dropApp`); the
next turn lends them again and asks only the stopped app. Behaviour for «auto off», «no turn id»,
«external turn» is unchanged.

**D2 — the approving option says it covers the session.** When the ask carries `remember` (auto-accept
first contact / once-per-session disclosure), its approval is a session grant, so the option reads
**«Allow for this session»** instead of «Allow once» on every surface:
- `@tentacle/protocol` `desktop.ts`: `export const DESKTOP_SESSION_ALLOW_NAME = "Allow for this session"`
  (a display constant beside `DESKTOP_LEASE_OPTION`; option `name` is a free string → no schema
  change, no `protocol.d/` note).
- core `PermissionRequest`: `readonly desktopSession?: true` (beside `desktopLease`,
  `core/src/permission.ts:127`); `desktopAskRequest` sets it when `decision.remember !== undefined`
  (`core/src/desktop-lease.ts:567-592`).
- daemon `permission-map.ts:56`: the `allow_once` option's `name` is `DESKTOP_SESSION_ALLOW_NAME`
  when `req.desktopSession`. The optionId stays `allow_once` (the Live Activity's Approve keeps
  working, and the answer is the same `allowed: true`).
- client `permission-router.ts`: `desktopSession: true` when the update's `allow_once` option is named
  `DESKTOP_SESSION_ALLOW_NAME` (display only — the answer is identical; a forged name changes a
  label, never what is granted).
- TUI `permission-ui.ts:421` and phone `permission-sheet.ts:375`: label from `req.desktopSession`.
  The executor confirms the phone builds its `req` through the shared router (or wires the flag
  where it maps the update); if not, wire it there.

#### Orchestrator decisions

- **OD1 — scope:** fix finding 1 (D1) and the wording (D2). Recommended, taken.
- **OD2 — finding 3 (bundle id vs name):** not fixed here (needs the helper's `launch` reply to name
  the app: native + wire). Recorded as debt for a follow-up; one extra ask, not a loop.
- **OD3 — wording:** relabel the option (amend. 1 says «Deny · Allow»), keep the title. The lease
  option on a lent-capable rule-9 ask is left as is.

### Owner questions

- **Q1 — is a focus-lost found at the pre-input check a person's stop?** Today the helper's focus
  check before typing (`main.swift:282-297`) stops every token and TS treats it as a person's stop
  (`desktop-leases.ts:99`), so a model that targets a background window (here: after opening its own
  Safari window) loses that app's grant and the whole turn's lend. This is the trigger of «asks
  continuously». Options: (a) keep — safest, the person sees asks; (b) helper: a pre-check miss is a
  refusal `not_focused` (like `covered`, no `stopAll`), while focus leaving DURING an armed lease
  stays a stop — fewer asks, but a person who clicked away no longer revokes the lend unless
  `user-input` caught it; (c) TS: `focus-lost` ends the lease and revokes the turn but keeps the app
  grant. Recommended: (b), as its own task (native macOS + Windows helpers). It changes what counts
  as a person's stop — a safety control — so it is the owner's call, not delegated.

### Files

1. `packages/protocol/src/desktop.ts` — `DESKTOP_SESSION_ALLOW_NAME`.
2. `packages/core/src/permission.ts` — `desktopSession?: true`.
3. `packages/core/src/desktop-lease.ts` — `desktopAskRequest` sets it.
4. `packages/tools/src/desktop.ts` — `decisionCtx` split (D1).
5. `packages/daemon/src/permission-map.ts` — the option name.
6. `packages/client/src/permission-router.ts` — the flag from the offered option.
7. `packages/tui/src/permission-ui.ts` — the label.
8. `apps/mobile/src/permission-sheet.ts` (+ its req mapping if separate) — the label.
9. `changelog.d/desktop-app-grant-repeat.fixed.md`.
10. Tests (below).

### Failure modes

- **Stop then a turn that never ends cleanly** (missed `turnFinished`): the revoked id stays; a new
  turn has a new id (`isRevoked` compares ids, `desktop-leases.ts:242-244`) → lent again; the stopped
  app asks. Converges.
- **Switch off mid-revoked-turn:** `lendable` false → `forgetGrants`, as today; the epoch also moved.
- **Daemon without an epoch** (`autoEpoch` absent → 0): off is still caught by `!lendable` →
  `forgetGrants` (T7 keeps that path pinned).
- **Two surfaces, one relabelled, one not** (skew): the label is display only; both send
  `allow_once` → the same grant. No wrong effect.
- **A non-auto ask:** no `remember` → no `desktopSession` → «Allow once» unchanged (pinned).
- **A pod's forged option name:** changes the label only; `gate` remembers from the toolset's own
  decision (`askable.remember`), never from the answer or the name.

### Tests

Red before green (§9), in the existing files and fakes:

1. `packages/tools/test/desktop-actions.test.ts`, describe «auto-accept lends…»: **T3c** — Notes and a
   second non-browser app (e.g. TextEdit) both granted in t1; the Notes lease's token `stopped`
   (`user-input`) → in t1 the TextEdit action still ASKS (D5) and that approval remembers nothing;
   after `turnFinished`, in t2 TextEdit runs unasked and Notes asks once. RED today (TextEdit asks in
   t2). Also a variant through `inputError: DesktopHelperError("stopped", …)` (the `act` path).
   Mutation: restore `forgetGrants` under `!auto` → red.
2. Same file, **T3** (~1015): `grantView(...)` is `{}` (not `undefined`) after the fix — assert
   `grantView("session-1")?.apps` is `undefined` instead (same property: no app lent).
3. `packages/core/test/desktop-lease.test.ts`: a `remember` ask carries `desktopSession: true`; a
   non-auto ask and a hard every-time ask do not. RED today.
4. `packages/daemon/test/desktop-permission-map.test.ts`: `desktopSession` → the `allow_once` option
   is named «Allow for this session», optionId unchanged; absent → «Allow once». RED today.
5. Client router test (beside the existing `desktopLease` mapping test): the option name → the flag.
6. TUI `permission-ui` test + phone `permission-sheet` test: the label. RED today.
7. T7 and T11 stay green unchanged (the switch paths).

## Execution

*— claude-code_2-1-332_agent (Claude), 2026-12-07*

**Load-bearing check first (repro re-run on the branch).** `.tentacle/tmp/desktop-app-grant-repeat/repro.test.ts`
(the doc's repro, relative imports) → `1 pass, 2 fail`: A green; B red exactly on the property
(`B next turn:` = Safari **and** Chrome asked); D red (finding 3, debt). So the bug reproduces and D1
is the right lever. After the fix the same file is `2 pass, 1 fail` (`B next turn:` = Chrome only;
D still red = the recorded debt).

**D1 — `packages/tools/src/desktop.ts:514-525`.** `decisionCtx` now computes
`lendable = store && turnId !== "" && auto(turnId)`, `auto = lendable && !isRevoked(...)`;
`!auto` still `endImplicit`, and ONLY `!lendable` calls `forgetGrants`. Behaviour for auto-off, no
turn id and a non-owner turn is unchanged (T7/T11 still green).

**D2 — the flag and the label.** `desktopSession?: true` on `PermissionRequest`
(`packages/core/src/permission.ts:131-141`), set by `desktopAskRequest` iff `decision.remember !== undefined`
(`packages/core/src/desktop-lease.ts:584-591`); the daemon names the `allow_once` option
`DESKTOP_SESSION_ALLOW_NAME` when the bit is set (`packages/daemon/src/permission-map.ts:57-67`), the
client derives the bit from that offered name (`packages/client/src/permission-router.ts:223-236`), and
the TUI (`permission-ui.ts:426`) / phone (`permission-sheet.ts:376-382`) label the first option from the
bit. Option id, kind and answer unchanged.

**Drift 1 (plan vs code, fixed in the plan's spirit).** The constant cannot live in
`@tentacle/protocol`: `packages/tui` does NOT depend on it at runtime (its protocol imports are
type-only and erased; no workspace link exists), so a value import made every TUI test fail on module
resolution. The constant now lives in `@tentacle/core` (`permission.ts:191-201`), beside the flag it
names — the one package all four surfaces already depend on. No wire change either way.

**Drift 2 (test shape).** The plan's T3c ("in t1 the TextEdit action still ASKS") only holds when the
stop ends the lease that covered TextEdit; a still-live person lease covers its own window in the
revoked turn (correct: D5 stops the LEND, not the person's lease). T3c therefore stops the lease
holder (TextEdit) and asserts: only its grant goes, the OTHER app (Notes) asks again in t1 (D5, and
that approval remembers nothing), then in t2 Notes runs unasked and TextEdit asks once. T3d is the
same property through the `act` path (`inputError: DesktopHelperError("stopped", …)`). Both were
written and shown RED on the pre-fix code (2 fails: 4 asks where 3 are expected — Notes re-asked in
t2), then green.

**Red → green evidence (per test file, before the source edits).**
- `tools/test/desktop-actions.test.ts` — T3c, T3d red (`2 fail`) → `51 pass`.
- `core/test/desktop-lease.test.ts` — the `desktopSession` case red → `55 pass`.
- `daemon/test/desktop-permission-map.test.ts` — the «Allow for this session» case red → `6 pass`.
- `client/test/desktop-action-permission.test.ts` — the offered-name case red → `10 pass`.
- `tui/test/desktop-action-choices.test.ts` — the label case red → `28 pass`.
- `apps/mobile/test/permission-sheet-desktop.test.ts` — the case was added but CANNOT run here:
  `apps/mobile` has no installed workspace links in this worktree (`Cannot find module
  '@tentacle/client'`), a pre-existing environment gap; `tsc -p apps/mobile` covers its types in the
  orchestrator's gate.

**Mutation checks (each applied, run, reverted):**
- `!lendable` → `!auto` in `decisionCtx` → T3c + T3d red (`49 pass, 2 fail`), reverted green.
- `desktopSession` unconditional in `desktopAskRequest` → the core case red, reverted green.
- Client: `desktopSession` whenever the tool is the desktop one → the client case red, reverted green.
- TUI: label unconditional → 6 cases red, reverted green.
- Daemon: the pre-fix code IS the mutation (always «Allow once») — that is its red run above.

**T3 (existing) adjustment.** Line 1015 now asserts `grantView("session-1")?.apps` is `undefined`:
after a person's stop the store legitimately keeps an empty per-session entry (`dropApp`), so the view
is `{}`, not `undefined` — same property (no app lent), as the plan's tests note 2 says.

**Regression run (narrow):** `tools` desktop-leases-d4 / desktop / desktop-wire / desktop-window-view /
desktop-thumbnail, `daemon` desktop-auto-accept / desktop-lease-rpc / desktop-lease-choice-rpc,
`client` remote-client-answer — all `0 fail`. `bunx biome check` on the 14 changed files: clean.
Full gate (typecheck, lint, whole suite) left to the orchestrator, as instructed. Changelog:
`changelog.d/desktop-app-grant-repeat.fixed.md`.

## Review

*— claude-opus-5-5, 2026-12-07* (fresh context; same model family as the plan author, not the executor)

**Verdict: APPROVE.** No HIGH/MEDIUM findings.

**Gate.** `bun run typecheck` clean; `bun run lint` clean (3258 files, 0 issues); `bun run test`:
first run `25267 pass / 24 skip / 1 fail` (an unidentified flake: the fail line was not captured),
two reruns `25268 pass / 24 skip / 0 fail`. The 6 touched test files: `167 pass / 0 fail`, the
phone `permission-sheet-desktop.test.ts` included (it DOES run in this worktree, contrary to Execution).

**Premises.** TRUE: grants reach the decision only under `auto` (`desktop.ts:539`); `gate`
remembers only `askable.remember` (`desktop.ts:979-981`); `close`/one-shot stop → `revoke` +
`dropApp` (`desktop-leases.ts:412-415`, `:457-461`); `turnFinished` clears the revocation
(`:430-432`); `noteEpoch` voids grants on any switch move (`:228-239`). The design doc already
states per-app scope (`docs/feat/desktop-auto-accept.md:429`: «a person's stop on that app → the
next action asks again»), so D1 aligns the code with it; the old wipe ran only when a SECOND
decision came in the revoked turn (inconsistent anyway).

**Mutations (each reverted, `cmp` byte-identical to a scratch backup, tree clean).**
`if (!lendable)` → `if (!auto)`: T3c + T3d red (49/2). Revocation ignored (`auto = lendable`):
T3, T3c, T3d red (48/3) — so «a revoked-turn approval remembers nothing» stays pinned by T3.

**Attacks tried.** (1) Global hotkey/menu/controls-lost stop: drops each armed token's app, keeps
other grants — matches design `:429`; holds. (2) Revoked-turn approval re-granting the stopped app:
no `remember` without `auto` (pinned by T3 under mutation); holds. (3) Forged option name from a
pod: client sets only a display bit; answer stays `allow_once`; holds. (4) Phone surfaces:
`ask-card.ts` takes labels from `sheetOptions`; the phone builds `req` via `RemoteClient`; holds.
(5) Privacy scan of the diff (IPs, user/host names, key paths): none.

**Not verified.** Mobile e2e not run (the phone change is one label in a pure function, unit-pinned).
The Live Activity widget shows the daemon's option name; the longer «Allow for this session» may
truncate there — check on a device.

**Executor.** Followed the plan; both drifts (constant in core, T3c shape) are reasoned and correct.
One false claim: the phone test was said to be unrunnable, but it runs.
