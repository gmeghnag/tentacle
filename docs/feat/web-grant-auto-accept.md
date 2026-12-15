# feat/web-grant-auto-accept — a browser the phone approves may follow the session's auto-accept

> **Status:** implementation (APPROVED — orchestrator decisions below; none weakens an AGENTS §7 trust rule)
> **Branch:** `feat/web-grant-auto-accept`
> **Size:** M · **Blast:** load-bearing (permission routing, auto-accept, web-grant trust) · **Suited:** Opus executes; mandatory fresh-context Opus Review
> **Changelog:** `changelog.d/web-grant-auto-accept.added.md`

## Context

*— claude-opus-5-5, 2026-12-15*

A browser admitted by a phone-issued web grant is the least trusted client: its
turns, the turns it steers and the wake chain after them are never answered by
the computer — neither by the session's auto-accept nor by browser AUTO
(`packages/daemon/src/hosted-session.ts:2294-2299`; `docs/feat/web-grant-core.md`
orchestrator decision 1). That stays the DEFAULT. Its cost: a person at a desk
chatting on web.tentacle.so, phone in a pocket, is stalled on every ask even
though their own laptop turns of the same session would run on auto-accept.

Owner decision 2026-12-15 («ok procedi», unowned-decisions audit #20): add a
**per-grant opt-in, set only from the phone that issues the grant**, OFF by
default. ON → that browser's turns follow the same auto-accept / browser AUTO
rules as a laptop turn of the session. OFF → today's behaviour exactly.
Human-only kinds (hooks trust — web-grant-core decision 4 —, `workflow_approve`,
`desktop_action`, a future `danger` option, …) stay human-only either way. The
browser can never set its own flag; a re-mint keeps the flag only if the phone
says so. Shown in the phone's list of authorised browsers, switchable off (or
revocable) at any time. Mockups first (≥2 variants, owner is colour-blind,
minimal style).

**Repro** (2026-12-15, this branch = `main` at `e70f24813`): the capability is
missing — the wire has no field (a phone's `autoAccept` is stripped by the strip
schema), and a web turn is never auto-answered (W1 green on main):

```
$ bun -e 'import {DeviceWebGrantParamsSchema as S} from "./packages/protocol/src/web-grant.ts"; const k="A".repeat(43); console.log(JSON.stringify(S.parse({browserKey:k,browserPqId:k,label:"b",origin:"https://x",sessionId:"s1",scope:"chat",ttlMs:1000,autoAccept:true})))'
{"browserKey":"AAAA…","browserPqId":"AAAA…","label":"b","origin":"https://x","sessionId":"s1","scope":"chat","ttlMs":1000}
$ bun test packages/daemon/test/web-autoaccept.test.ts
 14 pass
 0 fail
```

## Implementation

*— claude-opus-5-5, 2026-12-15* · **APPROVED** (orchestrator decisions below; none weakens an AGENTS §7 trust rule)

### Load-bearing assumption

**The computer answers a web turn's ask only through `HostedSession.autoRule`,
and the untrusted check there is keyed by the ask's turn id — so replacing
"untrusted ⇒ undefined" with "untrusted ⇒ undefined unless every grant that
touched this turn is live and flagged, then the laptop rules" is the whole
behavioural change, and reading the flag LIVE there makes a switch-off apply to
the next ask.**

- `autoRule(req, turnId)` (`hosted-session.ts:2294-2321`): the untrusted check
  is FIRST (`:2297-2299`), then `browser.autoApprove` (`:2304`), browser AUTO
  (`:2311`), then `answersAutoAccept && autoAccept && autoApproves(req,
  ownRequest(turnId, () => true))` (`:2314-2320`). Everything that answers as
  the computer reads it: `autoAnswers` (`:2280-2282`) → `recheckAsks`
  (`:2233`); `answerableRule` before the emit (`:2290-2292`, ask-flash: the
  marker and the answer never disagree); `autoAnswer` on the sweeps
  (`:2339-2345`).
- `untrustedTurns` is read ONLY there and in `untrustedCapture`
  (`grep untrustedTurns` → `:1208, :1614, :2263, :2273, :2297`).
- It is fed with a bare boolean today: `Connection.untrusted` =
  `principal.kind === "web"` (`connection.ts:1924-1926`) passed into
  `enqueue`/`prompt`/send-now/steer (`connection.ts:1272, 1815, 1851, 1878,
  1906`) → `markOrigin` (`hosted-session.ts:4383, 4496, 4522`) / `taint`
  (`:6293, :6307`); the wake paths pass `this.untrustedChain`
  (`:5295`, `:5823`). The web principal already carries its `grantId`
  (`connection.ts:272-282` → `web-allowlist.ts:20-24`,
  `device-accept.ts:277-281`), so the grant id is available at exactly the
  point where the boolean is made.
- `autoApproves` already excludes every human-only kind
  (`core/src/permission.ts:546-571`: `hooks_trust`, `workflow_approve`,
  `browser_action`, `question`, `agent_add`, `app_publish`,
  `container_preview`, `container_share`, `desktop_action`, non-auto
  `session_hop`), so falling through to it keeps them human-only.

### Preconditions

- **Grants are memory only** (`web-grants.ts:6-10`, owner Q2): a daemon restart
  ends every grant, so it ends every flag with it. The persisted untrusted mark
  (sidecar v7, `hosted-session.ts:2271-2276`, restored at `:1614-1615`) carries
  no grant id and keeps NOT carrying one.
- **The issuer is the principal, never a parameter** (`connection.ts:1036-1041`,
  `webGrantCaller` `:1097-1103`); list/revoke go through `webGrantManager`
  (`:1081-1086`, the laptop admin uses id `""`, which issued nothing).
- **A browser cannot reach any `device/*` method**: `web-allowlist.ts` is an
  allow-set (`WEB_READ_METHODS` `:33-41`, `WEB_CHAT_METHODS` `:49-55`) checked
  first in `Connection` (`connection.ts:580-585`); a new `device/*` method is
  refused for `web` by construction.
- **Only a trusted `serve` answers as the computer**: `answersAutoAccept: true`
  is set only in `serve.ts:1109`; the store exists only in `serve`'s
  `DeviceAuthority` (`serve.ts:949`), which is built (`:718`) before the session
  host (`:832`), so a live lookup can be handed to the host.
- **No renew path exists**: a second grant for a live key is refused
  (`web-grants.ts:94-97`, `duplicate-key`), so "re-mint" = a fresh
  `device/web_grant`, whose flag comes only from that call's params.
- **Clients never answer for the computer on a web turn by this change**: the
  phone/TUI client-side auto-answer is a separate path (see Notes/debt, finding
  F1) — this task changes only the daemon's rule and the grant data.

### Design

**Grant data (daemon, `web-grants.ts`).** `WebGrant` gains a MUTABLE
`autoAccept: boolean` (default false); `WebGrantInput.autoAccept?: boolean`.
`WebGrantStore.setAutoAccept(id, on): "ok" | "unknown"` (live grants only).
Memory only, like the rest of the grant (decision 3).

**Authority (`device-authority.ts`).** `issueWebGrant` passes the flag;
`WebGrantListing.autoAccept`; new `setWebGrantAutoAccept(callerId, grantId, on)`
→ `"ok" | "unknown" | "not-issuer" | "scope"`: switching ON requires
`grant.issuerDeviceId === callerId` (decision 1); OFF is allowed to any device
of the project (it only removes power, like revoke); a `read` grant refuses ON
(`scope`, decision 4). New `webGrantAutoAccept(grantId): boolean` = live
(`status === "live"`) AND flagged — the single read the session uses.

**Protocol (`protocol/src/web-grant.ts`, `methods.ts`) — additive only.**
- `DeviceWebGrantParams.autoAccept?: boolean` (absent = false).
- `DeviceWebGrantResult` granted arm: `autoAccept?: boolean` — the daemon echoes
  what it STORED, so a phone that asked for ON and gets the field absent (an
  older daemon stripped it) knows it was not applied and says so (decision 5).
- `WebGrantInfo.autoAccept?: boolean` (absent → older daemon → the phone hides
  the switch).
- New refusal `WebGrantRefusal.AutoAcceptScope = "auto-accept-scope"` (a
  bounded string; an older phone maps it to its generic line).
- New method `device/web_grant_auto_accept` `{ grantId, autoAccept: boolean }`
  → `{ status: "set", autoAccept } | { status: "refused", reason }` (reasons
  `unknown-grant`, `not-issuer`, `auto-accept-scope`). Device principal only
  (`webGrantCaller`); an older daemon → `MethodNotFound` → the phone's
  "update tentacle on <computer>" line. No update kind, no `PROTOCOL_VERSION`
  change, **no `protocol.d/` note** (nothing breaks: an older peer drops the
  field = OFF = today, which is the fail-closed direction). Regenerate
  `protocol.json` with `bun run schema:export` and add the new method's fixture
  (`protocol/test/json-schema.test.ts:1297`).

**Session (`hosted-session.ts`) — the decision.**
- The untrusted origin is no longer a boolean but the set of grant ids:
  `untrustedTurns: Map<turnId, Set<grantId>>` and, beside the existing
  `untrustedChain` boolean, `chainGrants: Set<grantId>`.
  `markOrigin(turnId, web?: readonly string[])` / `taint(turnId, grants)` add
  the caller's grant to the turn's set and to `chainGrants`; a person's turn
  clears the chain AND `chainGrants` (`:2253-2259` unchanged otherwise). A wake
  passes `untrustedChain ? [...chainGrants] : undefined`. A mark restored from
  the sidecar seeds an EMPTY set (no grant survives a restart).
- New option `webGrantAutoAccept?: (grantId: string) => boolean` (beside
  `answersAutoAccept`, `hosted-session.ts:802`/`:1607`, plumbed by
  `session-host.ts:546`/`:2340`); absent → always false.
- `autoRule`: if the turn is marked, return `undefined` unless the set is
  NON-EMPTY and `every(id => webGrantAutoAccept(id))`; then fall through to the
  SAME three laptop rules. Read live at each evaluation — never cached on the
  turn — so switching OFF (or revoke/expiry) applies to the next ask. A turn
  steered by a second, unflagged browser has that grant in its set → human.
- No sweep when the flag is switched ON (decision 6): a pending ask stays with
  the phone; the flag applies from the next ask.
- `Connection.untrusted` becomes `webOrigin: readonly string[] | undefined`
  (`[principal.grantId]` for `web`). `own` (`connection.ts:1918-1921`, desktop
  lending) and the hooks-trust precheck (decision 4 of web-grant-core) are
  untouched — human-only regardless of the flag.

**serve wiring (`cli/src/serve.ts`).** `reloadedHost` receives
`webGrantAutoAccept: (id) => devices?.webGrantAutoAccept(id) === true` and
passes it to `SessionHost`. Pod daemons, the worker, the relay never get it.

**Client + phone.**
- `RemoteClient.webGrantAutoAccept(grantId, on)` (`remote-client.ts` beside
  `:1588`/`:1598`).
- `web-grant-sheet.ts` (pure): `SheetChoices.autoAccept` (default false), a
  view row/toggle shown ONLY for scope `chat` (switching to `read` clears it);
  `grantParamsOf` sends `autoAccept` only when true. `WebGrantSheet.tsx` renders
  it (mockup variant). After a grant with ON whose result lacks the echo, the
  flow shows a one-line notice (older daemon) — pure decision in
  `web-grant-flow.ts`.
- `web-grants-list.ts` (pure): each row gets an `autoAccept` view (state word
  + switch; enabled ON→OFF for any row, OFF→ON only for `mine` rows of `chat`
  scope; hidden when the field is absent). `use-web-grants.ts`: a set call with
  pending/failed state like `revokes`, then refresh. `App.tsx:4026-4031` wires
  it like `revoke`.
- Laptop list (`cli/src/web-grants-admin.ts` / `devices-cmd.ts`): show the word
  `auto-accept` on a flagged grant (display only; the laptop can revoke, not
  switch).

**Mockups first** (owner rule, `docs/MOCKUP-BRIEF.md`): before any `.tsx`,
≥2 variants each of (a) the approval sheet with the new choice and (b) the
browsers list row, in `.tentacle/mockups/web-grant-auto-accept/` (light + dark,
never meaning by hue alone: the state is a WORD — «Auto-accept on/off» —, a
switch is reinforcement; «nuovo» marked). Recommended direction: the choice as
an off-by-default switch row under the scope choice, with one plain line
under it («Follows this session's auto-accept, like your computer. Off: every
ask comes to this phone.»); in the list, the word on the row's meta line plus
the switch. The executor marks the recommended variant, implements THAT one,
and records in Execution that the owner confirms the variant at live use.

#### Orchestrator decisions

Each the recommended option; none weakens a §7 trust rule (each is at least as
strict as the owner's text).
1. **ON only by the issuing phone; OFF by any device of the project.**
   Alternative "any device may switch ON" rejected (the owner said the issuer);
   "only the issuer may switch OFF" rejected (removing power is never a risk,
   same reach as revoke). The laptop admin cannot switch (it can revoke).
2. **Live read, never cached on the turn.** A switch-off/revoke/expiry applies
   to the next ask; an ask already answered stays answered.
3. **No grant persistence** (owner Q2 holds): the brief's "flag survives a
   daemon restart with the grant" becomes "after a restart there is no grant
   and so no flag: a resumed web turn is NOT auto-answered" — test T5. Persisting
   grants is a separate owner question, not taken here.
4. **`read` scope never carries the flag** (refused, `auto-accept-scope`): a
   read-only browser starts no turn; showing "auto-accept" on it would mislead.
5. **The daemon echoes the stored flag** in the mint result, so a version skew
   is never a silent drop.
6. **No sweep on switch ON**: pending asks stay with the phone.
7. **Union taint**: a turn, or the wake chain, is answerable only if EVERY grant
   that touched it is live and flagged; a person's turn clears the chain as
   today (web-grant-core decision 2 unchanged).

### Files

Dependency order:
1. `packages/protocol/src/web-grant.ts`, `methods.ts` (+ `schema/protocol.json`
   via `bun run schema:export`; `protocol/test/json-schema.test.ts` fixture).
2. `packages/daemon/src/web-grants.ts` — field, input, `setAutoAccept`.
3. `packages/daemon/src/device-authority.ts` — issue/list/set/lookup.
4. `packages/daemon/src/connection.ts` — mint param, list field, new method
   (via `webGrantCaller`), `webOrigin`.
5. `packages/daemon/src/hosted-session.ts` — grant sets, chain set, `autoRule`,
   option; `packages/daemon/src/session-host.ts` — option plumbing.
6. `packages/cli/src/serve.ts` — lookup wiring; `web-grants-admin.ts`/
   `devices-cmd.ts` — the word.
7. `packages/client/src/remote-client.ts` — the set call.
8. `apps/mobile/src/web-grant-sheet.ts`, `web-grant-flow.ts`,
   `web-grants-list.ts`, `use-web-grants.ts`, `ui/WebGrantSheet.tsx`,
   `App.tsx` (wiring), the list row's component.
9. Tests (below); `changelog.d/web-grant-auto-accept.added.md`.

### Failure modes

| Case | Convergence |
|---|---|
| Browser calls `device/web_grant_auto_accept` | Refused by the web allowlist before any handler (`connection.ts:580-585`); T3. |
| Another phone (not the issuer) switches ON | `not-issuer` refusal; flag unchanged. |
| Phone switches OFF while an ask of that browser pends unanswered | Pending stays with the phone; the next ask is human (T6). |
| Switch OFF races an ask's emit | `answerableRule` reads once before the emit and `autoAnswer` uses it in that tick (ask-flash) — either answered as marked, or shown unmarked to the phone; never a marked-but-unanswered ask. |
| Grant revoked/expired/idle mid-turn | `webGrantAutoAccept` = false (status not live) → next ask human. |
| Daemon restart | Grants gone; restored marks have empty sets → human (T5). |
| A second, unflagged browser steers a flagged browser's turn | Its grant joins the set → human. |
| Wake after a flagged browser's turn | Chain set = that grant → answered while it is flagged; a person's turn clears it. |
| Older daemon, newer phone | Field stripped → OFF; result lacks echo → phone notice; set method → `MethodNotFound` → update line. |
| Newer daemon, older phone | Field absent → OFF = today. |
| Session auto-accept OFF, flag ON | Falls through to the laptop rule → not answered (flag is permission to follow, not an auto-accept of its own) (T2b). |
| Human-only kinds (hooks trust, desktop, workflow approve, …) with flag ON | `autoApproves` false / hooks precheck unchanged → human (T7). |
| `read` grant with ON | `auto-accept-scope` refusal at mint and at set. |

### Tests

Red before green: every daemon test below is written first against `main`'s code
and must fail on the asserted property (not a compile error — add the protocol
field and the store field first, then the tests, then the `autoRule` change).
Extend `packages/daemon/test/web-autoaccept.test.ts` (its `dial` fake phone /
browser at the real `Connection`, W1–W7 pattern):

- **T1 flag OFF** (grant minted without it), session auto-accept ON: a web
  turn's shell ask reaches the phone unmarked (no `autoAnswer`) and waits;
  the tool runs only after the phone's answer. (W1 remains as the regression.)
- **T2 flag ON** + session auto-accept ON: the same ask is auto-answered
  (`autoAnswer: "autoAccept"`, `permission_resolved` in the same tick), tool runs
  with no phone attached. **T2b** flag ON, auto-accept OFF → waits.
- **T3 browser sets its own flag**: the browser connection calls
  `device/web_grant_auto_accept` → refused (allowlist); a non-issuer device
  switching ON → `not-issuer`; flag unchanged in `device/web_grants`.
- **T4 mint without the flag after a grant with it**: revoke, re-mint without
  `autoAccept` → listed OFF, asks human.
- **T5 restart**: a flagged browser's suspended turn, daemon reload from the v7
  sidecar → the resumed turn re-asks and is NOT auto-answered.
- **T6 switch OFF mid-session**: flag ON, first ask auto-answered; phone switches
  OFF; the next ask of the SAME turn waits for the phone.
- **T7 human-only**: flag ON + auto-accept ON: a `hooks_trust` / `desktop_action`
  / `workflow_approve` ask from the web turn still waits.
- **T8 mixed steer**: a flagged browser's turn steered by an unflagged browser →
  its next ask waits.
- Unit: `web-grants.test.ts` (setAutoAccept, default false, list copy),
  `device-authority` set rules (issuer/OFF-anyone/scope), protocol fixtures,
  mobile pure modules (`web-grant-sheet` default OFF, hidden for read,
  params only when ON; `web-grants-list` row states, enabled rules, hidden when
  absent; flow notice when the echo is missing).
- **Mutation** (§9): drop the `every(...)` check (answer any marked turn) → T1,
  T3-flag, T6, T8 fail; cache the flag on the turn → T6 fails; drop the empty-set
  guard → T5 fails.

**Core journey** (AGENTS §8; new file
`packages/daemon/test/web-grant-auto-accept-journey.test.ts`, real `serve`
`DeviceAuthority` + `WebGrantStore` + `SessionHost` with `answersAutoAccept`,
the phone as a `device` principal and the browser as a `web` principal at their
real `Connection` boundary with their real `initialize` capabilities — the
browser declares no blocking kinds): *the phone approves a browser with the
flag → the browser starts a turn → a shell ask is auto-accepted and the tool
runs*; and *the same without the flag → the ask reaches the phone and runs only
after its answer.* Cross-cutting rules it crosses: blocking-update fallback
(`blockingUnsupported`/`recheckAsks` with a browser attached), permission
routing to the phone, session auto-accept (shared, daemon-answered), ask-flash
marking. RED on `main` (the flagged case waits).

**Live use (required, not reachable by the agent):** on the owner's phone and a
desk browser — approve with the switch ON, run a shell ask with session
auto-accept ON (no phone touch), switch OFF from the list, next ask reaches the
phone. The task stays in `execution` until recorded.

### Notes/debt

- **F1 (pre-existing, out of scope, for the orchestrator):** a client's own
  auto-answer may still answer a web turn's ask. `RemoteSession.autoAcceptsTurn`
  returns true for EVERY turn when the session's shared auto-accept is ON
  (`packages/client/src/remote-session.ts:890-898`), and the phone's sheet
  auto-answers on it (`apps/mobile/src/permission-sheet.ts:735-744`), so an
  ATTACHED phone/TUI with auto-accept ON would answer an unmarked web-turn ask
  client-side — bypassing web-grant-core decision 1 today. Not verified
  empirically by this plan; verify with a permission-sheet unit test (shared+on,
  web turn id → `eligible` true). If real: a separate `fix/` (the daemon should
  mark web-turn asks "a person must answer", and clients honour it). This
  task's daemon tests use raw fakes, so they do not depend on it.
- Grant persistence across a restart is not added (decision 3).

## Execution

### Mockups (before any `.tsx`)

Four screens × light + dark, `«nuovo»` marked, token-only CSS, in
`.tentacle/tmp/web-grant-auto-accept/mockups/auto-accept.html` (plus the
inlined snapshot `auto-accept.inline.html`). Variants:

- **A (approval sheet, recommended)**: one switch row under the Access choices,
  a one-line detail, the state as the WORD On/Off — the switch only reinforces.
- B (sheet): a two-pill choice for auto-accept (rejected: it reads as a scope).
- **C (list row, recommended)**: the word «Auto-accept on/off» on the grant row
  with the switch beside it.
- D (list): a sub-row switch under each grant (rejected: taller rows, and the
  state word drifts from the switch).

Implemented A + C. `scripts/mockup-kit.ts inline` fails in this worktree
(`apps/mobile` has no `node_modules`, so `sources.ts` cannot resolve
`@tentacle/core`); the inliner is a verbatim copy of
`scripts/mockup-kit/inline.ts` minus that import, kept in the scratch dir
(`mockups/inline.ts`) — no repo change. Kit hash inlined: `0683c8b`.

### As built (in the plan's dependency order)

1. **Protocol** (`web-grant.ts`, `methods.ts`): `DeviceWebGrantParams.autoAccept?`,
   the granted arm's `autoAccept?` echo, `WebGrantInfo.autoAccept?`,
   `WebGrantRefusal.AutoAcceptScope = "auto-accept-scope"`, and the new
   `device/web_grant_auto_accept` `{grantId, autoAccept}` →
   `{status:"set",autoAccept} | {status:"refused",reason}`. `protocol.json`
   regenerated with `bun run schema:export`; the unions count in
   `json-schema.test.ts` 15 → 16 (the new result union). Additive only: no
   `PROTOCOL_VERSION` edit, no `protocol.d/` note.
2. **Store** (`web-grants.ts`): mutable `WebGrant.autoAccept` (default false),
   `WebGrantInput.autoAccept?`, `setAutoAccept(id, on)` = `ok` only for a live
   grant.
3. **Authority** (`device-authority.ts`): issue stores and echoes the flag
   (and refuses it at mint on a `read` grant: `auto-accept-scope`);
   `WebGrantListing.autoAccept`; `setWebGrantAutoAccept` (ON = issuer only, OFF =
   any device of the project, `read` refused); `webGrantAutoAccept(id)` = live
   AND flagged — the ONE live read the session uses.
4. **Connection** (`connection.ts`): mint forwards the flag and echoes what was
   STORED; the new method goes through `webGrantCaller` (device principal only —
   a browser is refused by the allowlist first); `untrusted: boolean` became
   `webOrigin: readonly string[] | undefined` (`[grantId]` for a `web`
   principal) at all five call sites; `own` untouched.
5. **Session** (`hosted-session.ts`, `session-host.ts`):
   `untrustedTurns: Map<turnId, Set<grantId>>` + `chainGrants`; `markOrigin` /
   `taint`; `autoRule` returns `undefined` unless the turn's set is NON-EMPTY and
   `every(id => webGrantAutoAccept(id))`, read LIVE at each evaluation, then
   falls through to the SAME three laptop rules; a restored mark seeds an EMPTY
   set; wakes pass `untrustedChain ? [...chainGrants] : undefined`; the lookup is
   a constructor option (`SessionHostOptions.webGrantAutoAccept`), absent = false.
6. **serve** (`cli/src/serve.ts`): `reloadedHost` takes the lookup as its last
   parameter and passes it only when a device route exists. No pod daemon, worker
   or relay gets it.
7. **Laptop list** (`client/src/web-grants-view.ts`): the word `auto-accept` on
   a flagged grant (display only).
8. **Client** (`remote-client.ts`): `webGrantAutoAccept(grantId, on)`.
9. **Phone**: `web-grant-sheet.ts` (off by default, shown only for `chat`, sent
   only when ON), `WebGrantSheet.tsx` (variant A row: state word + switch),
   `ConnectBrowserScreen.tsx` (clears the flag when the scope becomes `read`;
   shows the `delivering` notice), `web-grant-flow.ts`
   (`AUTO_ACCEPT_UNSUPPORTED_TEXT` when a grant asked WITH the flag is echoed
   WITHOUT it), `web-grants-list.ts` (state word + switch; ON→OFF any row, OFF→ON
   only `mine` + `chat`; hidden when the daemon did not report the field),
   `use-web-grants.ts` (`setAutoAccept`, pending/failed like `revokes`),
   `SettingsScreen.tsx` + `App.tsx` (wiring).

### Evidence

- **Load-bearing repro (before the fix)**: `DeviceWebGrantParamsSchema.parse({…,
  autoAccept: true})` printed JSON with no `autoAccept` — today's daemon drops
  the phone's choice silently.
- **Red before green**: the new daemon tests assert properties that `main` does
  not have (the field does not exist and a marked turn is never answered).
  Non-vacuity proved by mutation instead of a rerun of `main` (below): each
  mutation turns exactly the predicted tests red.
- **Mutations** (applied one at a time, narrow file, then reverted):
  - (a) drop the `every(webGrantAutoAccept)` loop (answer any marked turn) →
    T1, T6, T8 red (plus W1/W3/W4/W5/W6/W7), and the journey red on its
    no-flag arm.
  - (b) cache the flag on the turn at `markOrigin` → T6 red (T5/T8/W3/W7 too).
  - (c) drop the empty-set guard → T5 red (W7 too).
- **Tests** (all green, narrow files):
  `bun test packages/daemon/test/web-autoaccept.test.ts` 21 pass (W1–W7 + T1,
  T2, T2b, T5, T6, T7, T8);
  `packages/daemon/test/web-grant-auto-accept-journey.test.ts` 1 pass (14
  asserts: phone mints WITH the flag → the browser's shell ask is auto-answered
  and the tool runs with no phone answer; without the flag the ask reaches the
  phone and runs only after `allow_once`);
  `packages/daemon/test/web-grants.test.ts` 12, `device-authority-web.test.ts` 23
  (set rules, T4), `web-grant-rpc.test.ts` 12 (allowlist refusal, set, mint echo,
  outcome mapping), `packages/protocol/test/web-grant.test.ts` +
  `json-schema.test.ts` 29, `packages/client/test/web-grants-view.test.ts` 9,
  `apps/mobile/test/web-grant-{sheet,flow}.test.ts` +
  `web-grants-list.test.ts` 26, plus the two call sites the `webOrigin` change
  touched in `ask-flash.test.ts`/`browser-auto-approve.test.ts` and
  `serve-autoaccept-unattended.test.ts` — 160 pass / 0 fail together.
- **Typecheck/lint** (narrow, per the executor brief): `bunx tsc -p
  packages/daemon` and a scoped `tsc --noEmit` over the touched files — no errors
  in changed files (the repo-wide gate is the orchestrator's);
  `bunx biome check <changed files>` clean (`--write` applied first).
- **Environment note**: `apps/mobile/test/web-grant-sheet.test.ts` cannot resolve
  `@tentacle/transport/noise` in this worktree (`apps/mobile` has no
  `node_modules`); it was run with a temporary, gitignored symlink set under
  `apps/mobile/node_modules/@tentacle/` (removed after), 14 pass. The mobile
  `.tsx` files could not be type-checked here for the same missing install.
- **Owner's live use is NOT reachable by the agent** (phone + desk browser:
  approve with the switch ON, run a shell ask with session auto-accept ON with no
  phone touch, switch OFF from the list, next ask reaches the phone). The task
  therefore stays in `execution` until the orchestrator records it.

*— executor (GLM 5.3), 2026-12-15*

### Fix round 1

Review round 1's two findings, both fixed; the nit was already gone.

1. **MEDIUM (restored mark vs. a joining grant) — FIXED.**
   `packages/daemon/src/hosted-session.ts:1135` adds `RESTORED_MARK_GRANT`
   (`"\u0000restored"`); the constructor seeds a restored turn's set with it
   (`:1647`) and, when the chain is restored, adds it to `chainGrants` (`:1650`);
   `autoRule` refuses it BEFORE the store lookup (`:2348`), so it is never live
   whatever the lookup would say. A steer or a wake that joins the mark
   therefore cannot revive it. (Having the lookup decide was not enough: the
   tests' fakes answer `true` for any id, which is also the honest shape of a
   future store bug.)
2. **MEDIUM (lint red) — FIXED.** `biome check --write` on
   `packages/daemon/test/browser-auto-approve.test.ts` (formatting only).

**Tests added** (`web-autoaccept.test.ts`, T1-T8 describe): **T5b** a live,
flagged grant steering the resumed turn leaves `autoAnswers(baseAsk, "T1")`
false and the tool unrun; **T5c** a carried `chain` stays tainted after a live
flagged browser turn — the wake's ask is not auto-answered.

**Red before green** (pre-fix shape restored in place, then reverted —
`new Set()`, no chain sentinel):
`(fail) T5b … Expected: false / Received: true` and
`(fail) T5c … + "askme"`, `2 pass 1 fail` (`-t "T5"`).

**Mutations** (one at a time, reverted; `bun test … -t "T5"`):
- M1 `new Set()` again (keep the chain sentinel + refusal) → T5b red (the
  probe), T5/T5c pass: `2 pass 1 fail`.
- M2 drop `chainGrants.add(RESTORED_MARK_GRANT)` → T5c red (`+ "askme"`),
  `2 pass 1 fail`.
- M3 drop the sentinel refusal, keep both seeds → T5, T5b, T5c red,
  `0 pass 3 fail`.

**Gate (narrow, mine):** `web-autoaccept` 23, `browser-auto-approve` +
`web-grant-auto-accept-journey` + `web-grant-rpc` + `daemon-state-untrusted` —
**45 pass / 0 fail** together; `bunx biome check` on the three touched files
clean. The full gate (`bun run check`) and the simulator gate are run by the
orchestrator's script, not here.

*— GLM 5.3, 2026-12-15*

## Review

*— claude-opus-5-5, 2026-12-15* (fresh context; same model family as the planner, not the executor)

**Verdict: REQUEST-CHANGES**

1. **MEDIUM: after a restart the empty-set guard stops working once a grant joins the set** (`packages/daemon/src/hosted-session.ts:2282-2288`, guard at `:2327`). A restored mark is seeded as `new Set()`, and `size === 0` is the only thing standing for "a grant that died in the restart". `taint` then adds a new grant to that same set. So if a re-minted, flagged browser `g2` steers the resumed turn `T1` of the dead `g1`, `T1` becomes `{g2}` and its asks are auto-answered. That breaks decisions 3 and 7. Probe (a temporary test in `web-autoaccept.test.ts`, since removed): `autoAnswers(ask,"T1")` before the steer = `false`, after `enqueue(…,["g2"])` = **`true`**. The chain has the same hole: a restored `chain:true` has an empty `chainGrants`, so a flagged browser's turn makes a later wake `[g2]`. Fix: seed the restored sets, and `chainGrants` when `chain` is restored, with a never-live sentinel id. Add T5b (the steer) and a chain variant.
2. **MEDIUM: the gate is red on lint.** `packages/daemon/test/browser-auto-approve.test.ts:266` fails the formatter (`biome check --write` fixes it). Typecheck is green.
3. **Nit:** this doc ended with stray `</content></invoke>` tool text; it is removed by this edit.

**Gate:** the 14 touched test files give 152 pass, 0 fail. `bun run lint` fails with 1 error (#2). `bun run typecheck` passes. I did not run the full `bun run test` or the simulator gate.

**Mutations (all reverted; tree clean):**
- Never return early on a flag check (answer any marked turn): 10 red, including the journey and T1/T6/T8.
- Drop the empty-set guard: T5 and W7 red.
- Behave like `main` (never answer a marked turn): the journey, T2, T6 and T7 red.

**Attacks that found nothing:**
- A browser calling the set method is refused by the allowlist (web-grant-rpc 156).
- Human-only kinds go through `autoApproves`, and the hooks precheck for `web` is unchanged (`connection.ts:1980`).
- A revoked, expired or idle grant reads as not live.
- An older daemon strips the flag, and the phone shows a notice.

**Executor:** plan followed in order, with tests that each name the mutation that turns them red. It left a lint error and the doc artefact.

### Round 2

*— claude-opus-5-5, 2026-12-15* · reviewed `b38b58d59` (`git diff HEAD~1`)

**Verdict: PASS**

- **Finding 1 fixed.** A restored mark, and a restored `chain`, are now seeded with `RESTORED_MARK_GRANT` instead of being left empty (`hosted-session.ts:1647-1650`). `autoRule` refuses that id before any lookup (`:2348`). A person's turn still clears the chain, and the sentinel with it, as before.
- **Mutations (all reverted; tree clean):**
  - Seed an empty set again: T5b red.
  - Drop the chain's sentinel: T5c red.
  - Leave the sentinel to the lookup, which says ON: T5, T5b and T5c red.
- **Finding 2 fixed:** `bun run lint` is clean. `bun run typecheck` passes.
- **Tests:** web-autoaccept, the journey, browser-auto-approve and ask-flash give 37 pass, 0 fail. I did not run the full `bun run test` or the simulator gate.
- **Still open:** live use on the owner's phone (the task stays in `execution`).
