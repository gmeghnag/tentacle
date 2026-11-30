# feat/desktop-control-d0 — the `desktop_action` ask kind + the pure control-lease module

> **Status:** implementation (APPROVED — orchestrator decisions delegated by the owner, none weakens an AGENTS §7 rule)
> **Branch:** `feat/desktop-control-d0`
> **Size:** M · **Blast:** load-bearing (a new ask kind on the single broker, a protocol-meaning change → `PROTOCOL_VERSION` bump at merge) · **Suited:** Opus plan + mandatory fresh-context Review; DeepSeek exec
> **Changelog:** none — D0 adds no tool and no surface; nothing raises a `desktop_action` until D3, whose fragment names the feature. (The bump itself is recorded in `version.ts` by `bun run protocol:bump`.)

## Context

*— claude-opus-5-5, 2026-11-30*

Slice D0 of `docs/feat/desktop-control.md` (promoted 2026-11-30; TODO
`feat/desktop-control-d0`). The feature lets tentacle drive the user's own
desktop; its trust model (§3 of that doc) and the owner decisions of
2026-11-30 are the source of truth this slice encodes:

- every desktop action is asked through the ONE broker as a new kind
  `desktop_action`: never answered by the session's auto-accept, allow-once /
  deny only (never "always"), answered only by the owner (never an A2A/MCP
  caller);
- the one convenience is a **control lease**: one ask → ONE window, ≤ 10 min,
  within the current turn; inside it, actions on that window run unasked;
- **always asked, even inside a lease** (`hard`): launch, close, clipboard
  read, typing into a password field, any other window, any browser window,
  full-display capture; a window in `desktop.neverCapture` is refused;
- **extend +10 min only by a person** — at the PC (indicator) or from the
  phone banner (parity) — never by the model;
- the lease ends on expiry, stop (kill switch / phone / indicator), physical
  user input, the window closing, focus leaving it, turn end, detach.

D0 builds only the ask kind (both wire ends, the bump note) and the PURE lease
module with table tests. No OS helper, no `desktop_*` tool, no config key, no
UI (D1–D4).

**Correction to the eval's premise.** The eval says each kind "is classified
three times, and a new kind does not compile until it is". Only
`EXTERNAL_ANSWER` is exhaustive (`packages/core/src/permission.ts:141`, typed
`[K in PermissionKind]`). `autoApproves` (`:416-438`) is a deny-list and
`onceOnlyAsk` (`:464-473`) an allow-list: a new kind left out of them is
**auto-approvable and offered "always"** by default — fail-open. And the wire
reverse mappings fall back to `tool` (`permission-router.ts:159-182`,
`external/asks.ts:74-88`), which an external caller MAY answer
(`EXTERNAL_ANSWER.tool = "once"`, `:142`). D0's tests therefore pin each
classification by behaviour, plus a guard that makes the NEXT kind red.

**Repro** (2026-11-30, `main` at d859b3f1; script in
`.tentacle/tmp/desktop-control-d0/repro.ts`, run from that folder):

```ts
// feat/desktop-control-d0 repro: a `desktop_action` ask on today's code.
import { toPermissionRequest } from "../../worktrees/desktop-control-d0/packages/client/src/permission-router.ts";
import { autoApproves, externalMayAnswer, onceOnlyAsk } from "../../worktrees/desktop-control-d0/packages/core/src/permission.ts";
import { askOf } from "../../worktrees/desktop-control-d0/packages/daemon/src/external/asks.ts";

const u = {
  type: "permission_request", requestId: "r1", toolCallId: "c1",
  tool: "desktop_action", title: "Type into Notes", options: [],
} as never;
const req = toPermissionRequest(u);
console.log("client kind:", req.kind ?? "(none = tool)", "| autoApproves:", autoApproves(req, true), "| onceOnlyAsk:", onceOnlyAsk(req));
const ask = askOf(u, true);
console.log("external kind:", ask.kind, "| externalMayAnswer:", externalMayAnswer(ask.kind));
```

```
$ bun repro.ts
client kind: (none = tool) | autoApproves: true | onceOnlyAsk: false
external kind: tool | externalMayAnswer: true
```

Every value is the unsafe one: today a `desktop_action` ask would be
auto-accepted, offered "always", and answerable by an external caller.
`rg desktop_action packages` → no matches (the kind does not exist). The
executor re-runs this on `main` before any edit (adjust the relative paths to
its worktree); after D0 it must print `desktop_action | false | true` and
`desktop_action | false`.

## Implementation

*— claude-opus-5-5, 2026-11-30*

### Load-bearing assumption

**On the laptop/phone, an ask's kind is derived ONLY from the wire `tool`
name, by allowlist, in exactly two places — so mapping `desktop_action` there
(plus the three core classifications) covers every surface that may answer.**

- Client side: `toPermissionRequest` (`packages/client/src/permission-router.ts:159-182`)
  builds the request field by field; `kind` comes only from `update.tool ===
  <CONST>` spreads (`:163-174`). Its one caller is the router
  (`:452`), owned by `RemoteClient` (`packages/client/src/remote-client.ts:1096`),
  which the TUI runtime and the phone both use (mobile:
  `apps/mobile/src/connection.ts:424` `new RemoteClient(...)`).
- External side (A2A/MCP callers): `askOf` (`packages/daemon/src/external/asks.ts:73-96`),
  called at `packages/daemon/src/a2a/executor.ts:546` and
  `packages/daemon/src/mcp/tools.ts:1046`.
- Every auto-accept decision goes through core `autoApproves`:
  `packages/tui/src/permission-ui.ts:581,632`, `packages/cli/src/relay-policy.ts:65`,
  `apps/mobile/src/permission-sheet.ts:585`, `packages/daemon/src/hosted-session.ts:1978`.
  Every option list goes through core `onceOnlyAsk`:
  `packages/daemon/src/permission-map.ts:48` (what the daemon OFFERS),
  `packages/tui/src/permission-ui.ts:340`, `apps/mobile/src/permission-sheet.ts:329`;
  an answer with an option not offered is refused daemon-side
  (`packages/daemon/src/hosted-session.ts:2035`).

Proven by the repro above (both mappings yield `tool` today) and by
`rg -n "askOf\(|toPermissionRequest\(" packages apps` (only the three call
sites cited). `browser_action` is the exact precedent wired through the same
five places (`permission.ts:39,148,425,467`; `permission-router.ts:166`;
`asks.ts:78`).

### Preconditions

- **Single broker (AGENTS §7).** One `PermissionBroker` (`packages/core/src/permission.ts:333`),
  `holdUntilSet` queues rather than auto-approves (`:314-323`). D0 creates no
  broker, no requester and touches no wiring (`runEngineTui`, `startTui`,
  `RemoteClient` constructor): it adds a kind value, so the invariant holds by
  construction. Review checks the diff touches no `new PermissionBroker` /
  `setRequester` line.
- **No lasting approval for pod-supplied input (AGENTS §7).** `toPermissionRequest`
  never copies wire fields beyond its allowlist (`permission-router.ts:159-182`),
  so a pod cannot plant a lease, an extension or an auto-answer slack (same
  argument as `browserAuto`, `permission.ts:97-105`). A pod raising a
  `desktop_action` ask gets a once-only owner-only prompt and holds nothing on
  the laptop: the lease lives daemon-side on the host whose desktop it is (D3),
  and the tools are offered only by the worker and `serve`, never a pod (D1;
  browser precedent `packages/tools/src/browser.ts:13-15`).
- **Protocol (AGENTS §7).** No schema changes: `permission_request.tool` is a
  free string. The MEANING changes (an older client's auto-accept would answer
  it, exactly the 26 precedent, `packages/protocol/src/version.ts:40-46`) → a
  `protocol.d/desktop-action.md` note; `PROTOCOL_VERSION` is NOT edited
  (`scripts/protocol-bump.ts` folds the note at merge; note rules: file name
  `^[a-z0-9][a-z0-9-]*\.md$`, `:43-45`; no continuation line may start with
  `<digits>:`, `:51-57`).
- **Parallel task `feat/remote-access-u0c`** touches `session/open` and the
  daemon session host. D0 edits neither `hosted-session.ts` nor any
  `session-host*` / `session/open` file — `hosted-session.ts:1978` is only
  CITED (it already calls core `autoApproves`).
- **Persistence untouched.** A lease is never persisted (it dies at turn end);
  D0 adds no on-disk field.

### Design

**A. The ask kind** (mirror of `browser_action`, minus its AUTO mode — the
lease replaces it, and there is no `desktopAuto` slack):

1. `packages/core/src/permission.ts`: `export const DESKTOP_ACTION_TOOL =
   "desktop_action";` beside `BROWSER_ACTION_TOOL` (`:39`); `"desktop_action"`
   in the `kind` union (`:72-82`) + its doc comment; `EXTERNAL_ANSWER.desktop_action
   = "owner-only"` (`:141-159`); `req.kind !== "desktop_action"` in
   `autoApproves` (`:416-438`); `req.kind === "desktop_action"` in
   `onceOnlyAsk` (`:464-473`). `browserAutoAnswers` (`:448`) is unchanged and
   never answers it (it tests `kind === "browser_action"`).
2. `packages/client/src/permission-router.ts:166`: one spread
   `...(update.tool === DESKTOP_ACTION_TOOL ? { kind: "desktop_action" as const } : {})`.
3. `packages/daemon/src/external/asks.ts:76-88`: one more arm `u.tool ===
   DESKTOP_ACTION_TOOL ? "desktop_action"` + the comment at `:64-68`.
4. `protocol.d/desktop-action.md`: one paragraph — "A permission_request whose
   tool is desktop_action (a keystroke, click, capture or window action on the
   user's own desktop, docs/feat/desktop-control.md) must NEVER be
   auto-accepted and is offered allow-once or deny only; an older client's
   auto-accept would answer it, acting on the user's desktop with no human, so
   a mixed pair must fail at initialize instead."

Nothing else changes on the surfaces: the daemon offers allow-once/deny
(`permission-map.ts:48`), the TUI shows Yes/No (`permission-ui.ts:340`), the
phone shows Allow once/Deny (`permission-sheet.ts:329`). Desktop-specific
labels and the thumbnail are D3/D4.

**B. The pure lease module** — `packages/core/src/desktop-lease.ts` (React-free,
I/O-free; `now` is injected, a monotonic ms clock at the D3 call site;
exported from `packages/core/src/index.ts`). It owns every desktop decision
(AGENTS §7 "logic in pure modules"); the OS helper (D2/D5) only reports facts.

Types:

```ts
export const LEASE_MAX_MS = 10 * 60_000;
export const LEASE_EXTEND_MS = 10 * 60_000;
export interface DesktopWindow { readonly app: string; readonly id: string; readonly title: string; readonly browser?: true }
export type DesktopOp =
  | "observe" | "type" | "keys" | "mouse" | "focus"            // lease-coverable, window-scoped
  | "launch" | "close" | "clipboard_read" | "clipboard_write" | "display_capture"; // never covered
export interface DesktopAction { readonly op: DesktopOp; readonly window?: DesktopWindow; readonly passwordField?: true }
export type LeaseEndReason = "expiry" | "stop" | "user-input" | "window-closed" | "focus-lost" | "turn-end" | "detach";
export type PersonOrigin = { readonly kind: "indicator" } | { readonly kind: "device"; readonly deviceId: string };
export interface DesktopLease {
  readonly sessionId: string; readonly turnId: string; readonly window: DesktopWindow;
  readonly grantedAt: number; readonly expiresAt: number;
  readonly extensions: readonly { readonly by: PersonOrigin; readonly at: number }[];
  readonly ended?: { readonly reason: LeaseEndReason; readonly at: number };
}
export interface DesktopContext { readonly sessionId: string; readonly turnId: string; readonly now: number; readonly neverCapture: readonly string[] }
export type DesktopDecision =
  | { readonly verdict: "run" }
  | { readonly verdict: "ask"; readonly hard: boolean; readonly reason: string; readonly grants: boolean }
  | { readonly verdict: "refuse"; readonly reason: string };
```

Functions (each a table-tested pure function):

- `leaseStatus(lease, ctx)` → `{live: true, remainingMs} | {live: false, reason}`.
  Not live when: `ended` (its reason); `ctx.sessionId`/`ctx.turnId` differ
  (`turn-end` — fail-closed even if the turn-end event was missed); `now >=
  expiresAt` or `now < grantedAt` (`expiry` — a clock going back never
  lengthens a lease).
- `decideDesktopAction(lease | null, action, ctx)` — first matching rule wins:
  1. `action.window` app in `neverCapture` (case-insensitive) → `refuse`
     ("this window is never captured or controlled").
  2. op `display_capture` → `ask hard` ("the whole screen"), `grants: false`.
  3. op `launch` / `close` / `clipboard_read` / `clipboard_write` → `ask hard`, `grants: false`.
  4. a window-scoped op with no `window` → `refuse` (malformed; never guess).
  5. `window.browser` → `ask hard` ("use the browser tools"), `grants: false`.
  6. op `type` with `passwordField` → `ask hard`, `grants: false`.
  7. lease live (`leaseStatus`) AND same `app`+`id` → `run`.
  8. lease live, other window → `ask hard` ("another window"), `grants: false`
     (approving it runs that one action; the lease stays on its window).
  9. otherwise → `ask` (not hard), `grants: true`.
- `grantLease(decision, action, ctx)` → `DesktopLease | null`: a lease only
  for a `grants: true` decision, on `action.window`, `expiresAt = now +
  LEASE_MAX_MS`. Called by D3 ONLY after the broker returned `allowed: true`.
- `endLease(lease, reason, now)` → the lease with `ended` set; idempotent, the
  FIRST reason wins (a stop then a window-close reports "stop").
- `extendLease(lease, by, ctx)` → `{ok: true, lease} | {ok: false, reason:
  "not-live" | "not-a-person"}`: refused when the lease is not live; refused
  unless `by` is a well-formed `PersonOrigin` (runtime check: `kind` exactly
  `"indicator"`, or `"device"` with a non-empty `deviceId` — D4 feeds it from
  the wire, so it is validated, not trusted by type); else `expiresAt +=
  LEASE_EXTEND_MS`, appended to `extensions`. Same window and session by
  construction (it extends THIS lease object; it cannot retarget).
- `desktopAskRequest(decision, action)` → the `PermissionRequest` D3 raises:
  `kind: "desktop_action"`, `tool: DESKTOP_ACTION_TOOL`, `level: "ask"`,
  `title` naming the op and window title, and for `grants: true` stating the
  scope ("… — control this window for up to 10 minutes, this turn only"), for
  `hard` stating "asked every time" + the reason; `input: action`. (Pattern:
  `packages/tools/src/container-share.ts:29-30`.)

"Never by the model" is structural: no tool path reaches `extendLease` — the
module exposes it only to the two person channels D3/D4 wire (the helper's
indicator event, a client RPC from an attached device). D3's Review must pin
that no tool handler calls it.

#### Orchestrator decisions (owner delegated; each recommended, none weakens §7)

1. **Extend = `expiresAt + 10 min`** (the literal "+10 min" the person
   clicks), no cumulative cap: each extension is a person's own act and the
   turn bound still ends the lease. Alternative rejected: reset to `now + 10`
   (a click at 9 min left would add 1 min, contradicting the label).
2. **One lease per session; an approved other-window ask does not move it** —
   it runs that one action. A new lease needs the current one ended. Stricter
   than "moving" the lease, matches "other-window asked every time".
3. **A hard ask never grants a lease** (approving a launch does not hand over
   the launched window). Stricter.
4. **`clipboard_write` is always asked** (not window-scoped, so no lease can
   cover it). The owner list named clipboard *read*; asking for write too is
   stricter.
5. **End reasons include `focus-lost` and `detach`** (eval §3) beyond the five
   in the brief; D3 decides their triggers. Stricter.
6. **Grant ask uses the existing allow-once/deny options**, the lease scope
   stated in the title; desktop-specific button labels wait for D3/D4 (keeps
   D0 out of TUI/mobile render code).
7. **No `desktopAuto` slack / AUTO mode** (unlike browser B5b): the lease is
   the only convenience the owner approved.
8. **Module home `@tentacle/core`** (beside `permission.ts`, like
   `browser-switches`): the tools (D1/D3), daemon and clients all depend on
   core already.

### Files

In dependency order (no protocol schema file changes):

1. `protocol.d/desktop-action.md` — new (the bump note).
2. `packages/core/src/permission.ts` — constant, union member, three classifications, comments.
3. `packages/core/src/desktop-lease.ts` — new pure module.
4. `packages/core/src/index.ts` — `export * from "./desktop-lease.ts";`.
5. `packages/daemon/src/external/asks.ts` — the `askOf` arm + comment.
6. `packages/client/src/permission-router.ts` — the `toPermissionRequest` spread + import.
7. Tests (below).

NOT touched: `hosted-session.ts`, any session-host / `session/open` file
(parallel u0c), `version.ts`, `protocol.json`, TUI/mobile `src`.

### Failure modes

| Mode | Converges how |
|---|---|
| A kind classification forgotten (here or in a future kind) | `autoApproves`/`onceOnlyAsk` are fail-open lists → the new guard test (below) iterates `Object.keys(EXTERNAL_ANSWER)` and goes red for any kind other than `tool`/`session_hop` that auto-accept answers |
| Wire mapping missing on one end | the client test and the external-asks test each pin it; the repro is the integration check |
| Older client (version skew) | the note → bump at merge → `VersionMismatch` at `initialize`, never a silent auto-accept |
| Pod plants `kind`/lease fields in a `permission_request` | `toPermissionRequest` allowlist drops them (test: planted `kind`/`lease`/`extend` fields do not survive) |
| External caller in `both` mode | `askOf` → `desktop_action` → `owner-only` → `callerMayAnswer` false; `callerOptions` never shows it |
| Client answers `allow_always` | not offered (`permission-map.ts:48`) → refused (`hosted-session.ts:2035`) |
| Lease checked after its turn ended but `turn-end` event lost | `leaseStatus` compares `turnId` → not live |
| Clock goes backwards | `now < grantedAt` → `expiry`; never a longer lease |
| Expiry exactly at `expiresAt` | not live (`>=`), boundary-tested |
| Stop and window-close race | `endLease` first-reason-wins, idempotent |
| Extend on an ended/expired lease, or by a malformed origin (`{kind:"model"}`, empty `deviceId`) | `{ok:false}`; lease unchanged |
| Action without a window for a window op | `refuse`, never guess a target |
| neverCapture window also a browser / password | rule 1 wins: refuse |

### Tests

Red before green: each new assertion is run against the unmodified code first
(the kind tests fail on behaviour — `kind` undefined, `autoApproves` true —
not on a missing import: import the string literal `"desktop_action"` for the
red run, then switch to the constant). Mutation check on each: drop
`desktop_action` from `autoApproves` / `onceOnlyAsk` / one mapping → red.

- `packages/core/test/permission-kinds.test.ts` — `EXTERNAL_ANSWER` table
  gains `desktop_action: "owner-only"`; `autoApproves({kind:"desktop_action"})`
  false (own and not own); `onceOnlyAsk` true; **guard**: for every key of
  `EXTERNAL_ANSWER` except `tool` and `session_hop`, `autoApproves` is false
  (makes the next forgotten kind red).
- `packages/core/test/desktop-lease.test.ts` — new, table-driven:
  every rule 1–9 of `decideDesktopAction` (incl. rule order: neverCapture beats
  browser/password; hard beats a live lease on the same window for `close`);
  `grantLease` only on `grants:true`, `expiresAt = now + 10 min`;
  `leaseStatus` for each end reason, session/turn mismatch, `now == expiresAt`,
  `now < grantedAt`; `endLease` idempotence; `extendLease` adds exactly 10 min
  from `expiresAt`, refuses not-live, refuses `{kind:"model"}` and empty
  `deviceId`, keeps window/session; `desktopAskRequest` → kind, tool, scope
  text for a grant ask, "asked every time" for a hard one.
- `packages/client/test/desktop-action-permission.test.ts` — new, copy of
  `browser-action-permission.test.ts`: maps to `desktop_action`, auto-accept
  refuses, once-only; planted wire fields do not survive.
- `packages/daemon/test/external-asks.test.ts` — one case: `askOf` →
  `desktop_action`; `callerMayAnswer(..., "both")` false.
- `packages/daemon/test/desktop-permission-map.test.ts` — new: `permissionOptions`
  for `desktop_action` has no `allow_always`.
- `packages/tui/test/desktop-action-choices.test.ts` and
  `apps/mobile/test/permission-sheet-desktop.test.ts` — new, one case each
  (copies of the browser ones): no "always" choice is offered.

Gate: narrow files while iterating; `bun run check` before done (lint
baseline clean, AGENTS §6).

## Execution

*— (executor), (date)*

## Review

*— (reviewer), (date)*
