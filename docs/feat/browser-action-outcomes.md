# feat/browser-action-outcomes — actions return their outcome; `open` waits for load (E3)

> **Status:** done (merged 05290624; live use PASS 2026-12-12)
> **Branch:** `feat/browser-action-outcomes`
> **Size:** M · **Blast:** load-bearing · **Suited:** Opus plans + executes; MANDATORY fresh-context Review red-teaming the gate ordering and the single broker (AGENTS §7), with a before/after on a real agent task
> **Changelog:** `changelog.d/browser-action-outcomes.changed.md`

## Context

*— claude-opus-5-5, 2026-12-11*

Slice **E3** of [eval/browser-efficiency](../eval/browser-efficiency.md) (lever row 4,
§«Levers»; slice row «E3 outcome actions»). Owner 2026-12-11: «Si metti in coda E3».

**Problem.**
1. `browser_open` returns as soon as Chrome has created the tab: `ops.js` `open()`
   calls `chrome.tabs.create`/`update` and replies at once
   (`apps/browser-extension/src/ops.js:126-139`); the tool then says «it may still
   be loading» (`packages/tools/src/browser.ts:530`). A read right after it can hit
   the page before `<body>` exists — seen live on 2026-12-11 on a news site
   ([fix/browser-read-no-selector](../fix/browser-read-no-selector.md), Live use).
   The eval measured 3/8 pages that read differently at DOMContentLoaded than at load.
2. `browser_click` / `browser_type` report only «clicked X — read the tab to see
   the result (it may be navigating)» (`browser.ts:840`, `:907`). The model must
   spend a follow-up call (410–2556 tokens) just to learn whether anything
   happened. The page script cannot tell: it dies on navigation. The eval
   measured page load after a click at 193–446 ms and an outcome line at 25–50 tokens.
3. A page that opens an `alert/confirm/prompt` from a click blocks its renderer:
   the content script's reply never comes, and today the op hangs until the hub's
   30 s timeout (`packages/cli/src/browser-host.ts:225`, `:379-381`) with the
   misleading «the browser did not answer in time».

**Correction to the eval's premise (verified).** The eval (lever row 4) assumes
the cross-domain gate «pauses `Document` requests with `Fetch` and asks», so
«wait for load» could block behind an unanswered ask. **No such gate exists in
the code:** there is no `Fetch.` use anywhere in `apps/browser-extension/src` or
`packages/*/src` (`rg "Fetch\.|requestPaused"` → no hits outside tests). Every
ask is raised daemon-side, BEFORE the extension is sent the act:
probe → classify → `gate` (the ONE broker) → act (`browser.ts:827-833` click,
`:879-890` type, `:508-514` open, `:365-372` reopen). That makes the ordering
simpler and is what this plan pins: the outcome wait lives entirely inside the
extension's act/open op, which is sent only after the ask was answered yes.

**Constraints.** Scope = E3 only (no `snapshot`, no read-side wait, no adoption
of tabs the page opens). No new trust: no new laptop effect, no new ask kind, no
lasting approval. Pre-public: no compat shim for an old extension.

**Repro (feat: the capability is missing).** Static, from the code cited above:
the `open` reply is built before any load event (`ops.js:138`); the click/type
replies carry no URL/status (`page.js:765-766`, `:796-797`;
`browser.ts:837-842`). The executor re-confirms on `main` with the RED tests of
§Tests (they fail on today's code on the outcome assertions, not on imports).

## Implementation

*— claude-opus-5-5, 2026-12-11*

### Load-bearing assumption

**Every extension op that acts or navigates is sent only after the session's one
broker answered yes, so an outcome wait inside that op can never sit in front of
an ask.** Proven:

- `gate()` awaits `ask(...)` and returns a refusal on deny/no-asker
  (`browser.ts:394-437`); its callers `return refused` before any act call:
  open `:513-514` (act `:523`), click `:831-833` (act `:833`), type `:889-890`
  (act `:891`), reopen `:369-372`.
- The probe (`probe: true`) is the only extension call before the ask and does not
  act (`page.js:761`, `:773`).
- The extension never asks: «the decision to ask is the daemon's»
  (`ops.js:1-5`); no `Fetch` pause exists (above).

So the order is structurally: probe → ask → (allowed) act + outcome wait → reply.
A denied ask sends no act, hence no outcome. This plan adds NOTHING before `gate`
and keeps the outcome wait inside the act op; a test pins it (T1).

### Preconditions

- Hub per-op timeout 30 s (`browser-host.ts:225`, `:379-381`): every bounded wait
  below must sum well under it (budget ≤ 12 s, pinned by T6).
- `chrome.tabs.onUpdated` is already wired to `ops.onTabUpdated`
  (`background.js:53`, `ops.js:164-173`); the manifest already holds `tabs`
  (`manifest.json:13`), which gives `url`/`status` in `onUpdated` and
  `openerTabId` in `onCreated`. **No new permission** (no `webNavigation`).
- Ops are unit-testable over a fake `chrome` with injected timers
  (`ops.js:55-57` `setTimer/clearTimer`; `test/ops.test.ts:6-60`).
- Outputs go through `clean()` = redactor URL masking + net (`browser.ts:202-203`)
  and the page-controlled part sits under `untrustedFrame(origin)`
  (`browser.ts:530`, `:840`).
- `learn(s, tab, url, from)` already turns a navigation to a never-approved domain
  into a note (`browser.ts:315-325`); today it only fires at the next `open`/`read`.
- The MAIN-world hook is injected only into session-owned tabs (`ops.js:145-173`,
  `console-hook.js:1-6`) and reaches `page.js` via a `CustomEvent`.
- The browser hub link (`packages/browser/src/link-schema.ts`) is not the session
  protocol (`@tentacle/protocol`): no `PROTOCOL_VERSION` note is needed.

### Design

**Extension (`ops.js`) — one tab watcher.** `watch(tab)` registers a listener set
notified by `onTabUpdated` (url change, `status: loading|complete`), a new
`onTabCreated` (a tab whose `openerTabId === tab`), `onTabRemoved`, `takeBack`
(tab left the session) and a new `onDialog`. It records the first navigation
(url change or `loading`), the final `complete`, a new tab, a dialog, or loss.
Bounded constants, exported:

| constant | value | for |
|---|---|---|
| `OPEN_LOAD_MS` | 8 000 | `open`: wait for `status: complete` |
| `ACT_REPLY_MS` | 3 000 | the page's reply to an act (a modal dialog blocks it) |
| `SETTLE_MS` | 700 | after the act: time for a navigation/new tab/dialog to start (measured 193–446 ms) |
| `ACT_LOAD_MS` | 8 000 | after a navigation started: wait for `complete` |

1. **`open`**: after `create`/`update`, wait for `complete` up to `OPEN_LOAD_MS`;
   reply `{ tab, url, title, loading }` with the tab's FINAL url/title
   (`chrome.tabs.get`), `loading: true` when the cap hit. Never hangs.
2. **`click` / `type` act** (not the probe): `watch(tab)` is armed BEFORE
   `sendMessage`; the reply is raced with `ACT_REPLY_MS`. Then:
   - reply is an error (`expect` mismatch, missing element, …) → returned as
     today, **no wait, no outcome** (nothing acted);
   - reply ok, or Chrome's «message port closed» while the watcher saw a
     navigation (the page unloaded mid-reply) → wait `SETTLE_MS`; if a
     navigation started, wait for `complete` up to `ACT_LOAD_MS`;
   - no reply within `ACT_REPLY_MS` → outcome `no-answer` (a dialog may be open);
   - reply ok with `outcome`: `{ kind: "navigated", url, title, loading } |
     { kind: "new-tab", tab, url } | { kind: "dialog", type, text } |
     { kind: "no-answer" } | { kind: "closed" } | { kind: "left" } |
     { kind: "none" }` (several may be listed: `outcomes[]`).
   - `left` (the user dragged the tab out) reports NO url — the tab is the
     user's again (`takeBack`, `ops.js:362-370`).
3. **Dialogs**: `console-hook.js` wraps `alert/confirm/prompt` to emit
   `__tentacle_dialog` (`{type, text ≤ 200}`) before calling the original;
   `page.js` forwards it with `chrome.runtime.sendMessage({target:"tentacle-bg",
   kind:"dialog", …})`; `background.js` routes it, only from
   `sender.tab.id` of a session tab, to `ops.onDialog`. The text is page data
   (the page can fake the event — harmless: it is untrusted text in the frame
   either way). If the IPC does not leave a blocked renderer, the
   `no-answer` path still reports honestly (to confirm live, see Failure modes).
   The agent cannot dismiss a dialog (out of scope): the line says the user must.
4. **New tab** opened by the page: reported (id + url, masked), **not adopted**
   into the session (widening ownership is a separate decision).

**Daemon (`browser.ts`).**
- `open`: prints `loaded` or `still loading after 8 s — read again if it looks
  incomplete`; `learn()` gets the FINAL url (a redirect at open is flagged at once).
- `click`/`type`: after `actedOnOther`, render the outcome lines inside
  `untrustedFrame(origin of the final URL)` (a cross-origin navigation shows the
  NEW origin in the frame), through `clean()`; on `navigated` call
  `learn(s, tab, url, before)` so a redirect to a never-approved domain is noted in
  the SAME result. `visit()` stays as today (only facts approved pre-act).
- An extension without `outcome` (old build) → today's wording; no shim, it is
  just an absent optional field.
- No change to `gate`, `classifyAction`, `probe`, the concurrency keys or the
  ask payload.

**Bump** `apps/browser-extension/manifest.json` `version` 0.3.1 → **0.4.0**.

#### Orchestrator decisions

- **D1 — signal for «loaded»:** `tabs` `status: "complete"` (≈ window load),
  not DCL — the eval's 3/8 differ at DCL. *Rec, taken.*
- **D2 — caps:** 8 s open / 8 s after a navigation, 3 s reply, 700 ms settle;
  total ≤ 12 s < hub 30 s. *Rec, taken.*
- **D3 — no `webNavigation` permission:** `tabs.onUpdated/onCreated` suffice; no
  new install warning. *Rec, taken.*
- **D4 — new tabs reported, not adopted.** *Rec, taken* (adoption widens what the
  session holds: its own slice).
- **D5 — dialogs: MAIN-hook detection + `no-answer` fallback; no dismiss.**
  *Rec, taken.*
- **D6 — no read-side wait** (`read` on a still-loading page): left to E2. *Rec, taken.*

None weakens an AGENTS §7 rule: no ask moved, added or removed; the single
broker is untouched; no lasting approval; pods have no browser tools.

### Files

1. `apps/browser-extension/src/ops.js` — watcher, constants, `open` wait, act path,
   `onTabCreated`, `onDialog`.
2. `apps/browser-extension/src/console-hook.js` — dialog wrappers.
3. `apps/browser-extension/src/page.js` — forward `__tentacle_dialog`.
4. `apps/browser-extension/src/background.js` — wire `tabs.onCreated`, route `dialog`.
5. `apps/browser-extension/manifest.json` — version 0.4.0.
6. `packages/tools/src/browser.ts` — render outcome/loading, `learn` on navigation,
   tool descriptions (click/type/open) updated.
7. Tests: `apps/browser-extension/test/ops.test.ts`, `packages/tools/test/browser-actions.test.ts`,
   new `packages/tools/test/browser-outcome-journey.test.ts`.
8. `changelog.d/browser-action-outcomes.changed.md`; this doc.

### Failure modes

| case | convergence |
|---|---|
| ask denied / no asker | `gate` returns before the act: no act op, no wait, no outcome (T1) |
| ask pending for minutes (phone) | no extension op in flight; the hub timeout cannot fire (T1) |
| act refused by `expect` (page changed) | error returned, no wait (T3) |
| page never reaches `complete` (ads, long-poll) | cap → `loading: true`, honest «still loading» (T2) |
| modal dialog blocks the reply | `dialog` (hook) or `no-answer` after 3 s; never the 30 s hub timeout (T4) |
| navigation unloads the page before it replies | port-closed + observed navigation = acted (T3) |
| redirect to a never-approved domain | `learn` note in the same result (T5) |
| tab closed / dragged out during the wait | `closed` / `left` with no url; watcher removed (T3) |
| two acts on one tab | serialized by `browser:tab:N` write key (unchanged) |
| turn cancelled during a wait | bounded ≤ 12 s; the op finishes and is discarded (known debt, no hub cancel) |
| old extension, new daemon | no `outcome` → today's wording |
| watcher leak | every exit path (`complete`, cap, error, removal) clears timers + listener (T6) |
| dialog IPC from a blocked renderer | UNVERIFIED: confirm live; `no-answer` covers it |

### Tests

Red before green (§9), each failing on today's code on the named assertion;
non-vacuity by mutation noted.

- **T1 gate ordering (load-bearing)** — `browser-actions.test.ts`: a `spyAsk`
  whose answer is a deferred promise; while unanswered, the backend has seen only
  the probe (no act op); deny → no act op, result has no outcome text; allow →
  act op then the outcome line. Mutation: move the act call above `gate` → red.
- **T2 open waits** — `ops.test.ts`: `open` does not resolve before a fake
  `onTabUpdated(complete)`; with no `complete`, resolves at `OPEN_LOAD_MS` with
  `loading: true` (injected timers).
- **T3 act outcomes** — `ops.test.ts`: navigation (url + loading + complete),
  same-page none, new tab (`onTabCreated` with `openerTabId`), port-closed with
  navigation = acted, `expect`-refusal = no wait, `closed`, `left` (no url).
- **T4 dialog** — `ops.test.ts`: never-resolving `sendMessage` → `no-answer` at
  `ACT_REPLY_MS`; with `onDialog` → `dialog` with capped text.
- **T5 daemon rendering** — `browser-actions.test.ts`: a navigated outcome to an
  unvisited domain yields the frame of the NEW origin + the `learn` note; masked
  secrets in the url stay masked.
- **T6 bounds + cleanup** — the four constants sum < 30 000; after each path no
  timer remains (fake timer list empty) and the watcher set is empty.
- **Journey (single principal pair: agent → user's phone/TUI ask → Chrome)** —
  `browser-outcome-journey.test.ts`: the real `createBrowserToolset` over a
  backend adapter that calls the REAL `createOps(...).handle` with a fake chrome;
  `browser_click` on a submit → `browser_action` ask through the spy broker
  (`browserAuto` set, auto-accept untouched) → allowed → fake chrome navigates →
  the result names the new URL. Red on today's code (no outcome).

**Validation beyond the gate.** `bun run check` green. Review runs a
before/after on a real agent task (eval «Not proven»: fewer turns, not only
fewer calls). Live use: the owner's Chrome (orchestrator drives the assistant
daemon through its MCP, the owner approves opens on the phone): open a news
site → read immediately has `<body>`; click a link → result names the new URL;
a dialog page → `dialog`/`no-answer`, not a 30 s timeout.

## Execution

*— claude-opus-5-5, 2026-12-11*

**Load-bearing check, re-run first: HOLDS.** `gate()` awaits the broker and the
callers return its refusal before any act call (open, click, type, reopen —
`browser.ts` `gate`, `createOpenTool`, `createClickTool`, `createTypeTool`,
`onTab`); `rg "Fetch\.|requestPaused" apps/browser-extension/src packages/*/src`
→ no hits. The hub passes an op's `result` through untouched
(`cli/src/browser-host.ts:274-288`), so `outcomes` reaches the daemon with no
schema change. Pinned by T1 (an unanswered ask: only the probe was sent).

**As built, in order.**
1. Extension `ops.js`: constants `OPEN_LOAD_MS/ACT_REPLY_MS/SETTLE_MS/ACT_LOAD_MS`
   (`:12-19`); one watcher per act (`watch` `:144`, `until`, `notify`) fed by
   `onTabUpdated` (url / `loading` → navigated, `complete` after it → loaded),
   `onTabCreated` (`:297`, `openerTabId`), `onTabRemoved` (→ `closed`),
   `takeBack` (→ `left` unless closed) and `onDialog` (`:305`, only a session
   tab's, type whitelisted, text ≤ 200). `open` (`:204`) waits for `complete`
   up to the cap and replies the FINAL url/title + `loading`; `act` (`:259`)
   is the click/type path (probe unchanged). `watching()` (`:680`) exposes the
   live watcher count for T6.
2. `console-hook.js:44-58`: `alert/confirm/prompt` wrappers emit
   `__tentacle_dialog` then call the original. `page.js:881` forwards it to the
   worker; `background.js:51` wires `tabs.onCreated`, `:60` routes `dialog`
   with `sender.tab.id`.
3. `manifest.json` 0.3.1 → 0.4.0.
4. `browser.ts`: `outcomeOf` (`:809`) renders each outcome, `learn`s a
   navigation; click (`:901`) / type (`:960`) frame under the FINAL origin;
   open (`:533`) says `loaded` / `still loading after 8 s`; an extension
   without `outcomes`/`loading` keeps today's wording. Descriptions of
   open/click/type say what the result carries.
5. Tests + changelog fragment.

**Drift from Implementation (all minor).**
- One field `outcomes: [...]` instead of `outcome` + `outcomes[]` (the plan
  allowed both; one shape is simpler for both ends).
- `open` of a NEW tab checks `chrome.tabs.get(id).status` right after
  `create`: its `complete` can fire before the watcher exists (an existing tab
  is watched BEFORE `update`).
- `left`/`closed` win over a navigation seen before (no url of a tab that is
  the user's again, or gone).
- A `no-answer` act reply has no `typed`: `browser_type` then omits the typed
  echo instead of printing an empty one.
- Extra test (not listed): `page.test.ts` — the hook reports a capped dialog
  and still returns the page's real answer.
- Known debt kept: `left` does not mark the tab handed-over daemon-side; a
  later call on it may hit the pre-existing reopen path (`onTab`), as a
  drag-out already did before this change (not E3 scope).

**Red before green.** `ops.test.ts` E3 block on today's `ops.js` (constants
added first so the failure is on assertions, not the import): **15 fail**
(`timed out waiting for 8000/700/3000 ms` = no wait/outcome exists;
`toMatchObject` on `loading`). `browser-actions.test.ts` E3 block on today's
`browser.ts`: **4 fail** on `toContain` (T1's on «navigated to …», T5 ×3).
Journey on today's `browser.ts`: **1 fail** on `toContain("· loaded")`.

**Green.** `bun test apps/browser-extension/test packages/tools/test/browser-actions.test.ts
packages/tools/test/browser-outcome-journey.test.ts packages/tools/test/browser.test.ts
packages/tools/test/browser-switches.test.ts packages/cli/test/browser-install.test.ts`
→ **212 pass, 0 fail**. `bunx biome check` on every changed file → clean.

**Mutations** (scratch runner in `.tentacle/tmp/browser-action-outcomes/`,
apply → run the named file → restore byte-identical, verified):

```
KILLED   T1 act before gate (click) (3 fail)
KILLED   T2 open does not wait (2 fail)
KILLED   T3 port-closed+navigation = error (1 fail)
KILLED   T3 left reports the url (1 fail)
KILLED   T4 no reply cap (2 fail)
KILLED   T4 dialog from any tab (1 fail)
KILLED   T6 watcher leak (10 fail)
KILLED   T5 frame = pre-act origin (1 fail)
KILLED   T5 no learn on navigation (2 fail)
KILLED   Journey: click ignores outcomes (1 fail)
KILLED   Hook: original not called (1 fail)
```

**Not done here (needs the owner / orchestrator).** Full gate (`bun run check`)
is the orchestrator's script. Live use on the owner's Chrome (open a news site
→ immediate read has `<body>`; click a link → new URL in the result; a dialog
page → `dialog`/`no-answer`, not 30 s) and the Review's before/after on a real
agent task are NOT recorded: the task stays `execution` until they are. The
row «dialog IPC from a blocked renderer» stays UNVERIFIED until that live run
(`no-answer` covers it either way). No `protocol.d/` note: the hub link is not
the session protocol and `outcomes`/`loading` are absent-tolerant fields.

### Fix round 1

*— claude-opus-5-5, 2026-12-11*

**R1 MEDIUM (refusal + coincident navigation reported as done): FIXED.**
`ops.js:34` adds `PORT_CLOSED = /message port closed/i`; `ops.js:286` now
returns ANY error reply as the page's refusal unless it is Chrome's «port
closed» AND the tab navigated or went away (Design 2's exact rule). New test
`ops.test.ts` «an `expect` refusal with a concurrent navigation stays the
refusal»: the page fires `onTabUpdated(loading)` then answers a refusal.
**Red** on the old line: `toEqual` got `{ok:true, outcomes:[navigated]}`
(5 s, it waited `ACT_LOAD_MS`). **Green**: `bun test apps/browser-extension/test
packages/tools/test/browser-actions.test.ts packages/tools/test/browser-outcome-journey.test.ts`
→ 159 pass / 0 fail; `bunx biome check` on both files clean.

**Mutations** (applied by hand, reverted, file re-verified 44/44):

```
KILLED  PORT_CLOSED match bypassed (true || …)   → new refusal test red
KILLED  navigated clause dropped (false || gone) → T3 «port closed + navigation = acted» red
```

Dropped while writing it: a «refusal while the tab is closed» test — it
exercises the pre-existing no-reply branch (the close wakes the wait before
the reply lands; a closed tab cannot reply in Chrome), not this finding.
The SPA `pushState` question and live use stay as the Review states.

### Live use (2026-12-12)

*— claude-opus-5-5, 2026-12-12 (orchestrator)*

Owner's Chrome, extension 0.4.0 (installed by `tentacle browser setup` and reloaded by the owner; the first real run earlier that day still had 0.3.1, so E3's extension half was not live then), daemon 0.14.0+ccd3a72f, model Qwen4 (assistant profile), via the daemon MCP `session_start`; the owner approved the open on the phone. Tool results quoted by the model:
`browser_open` → `opened tab … · https://www.ilmessaggero.it/ · Il Messaggero · loaded`;
`browser_click e22` (first headline) → `clicked Sarà Sanremo, le pagelle dei look… on tab …` + `navigated to https://www.ilmessaggero.it/schede/sara_sanremo_pagelle_look_…-9945803.html · Sarà Sanremo, pagelle look: … · loaded`.
**PASS:** open waits for load; a click reports the navigation, the final URL and the load in the same result.

## Review

*— claude-opus-5-5, 2026-12-11* (fresh context; same model as the planner, different from the executor)

**Verdict: REQUEST-CHANGES** (1 MEDIUM).

1. **MEDIUM — a refused act is reported as done when any navigation coincides.**
   `apps/browser-extension/src/ops.js:281` treats ANY error reply as «acted» once
   the watcher saw a navigation (`!replied.ok && !w.navigated`). The plan (Design 2)
   limits this to Chrome's «message port closed». Repro (scratch, ops fake): the page
   answers `expect` refusal «the target changed … nothing was done» while a meta-refresh
   / auto-reload fires `onTabUpdated(loading)` → op returns
   `{ok:true, outcomes:[{kind:"navigated",…}]}`, and `browser.ts:893-906` prints
   «clicked X … navigated to …» (and `browser_type` «submitted its form»). A loud
   refusal becomes a silent false success. Fix: only count a port-closed/receiver-gone
   error as acted (match the message), keep every other error as the page's refusal;
   add a test with a refusal + concurrent navigation (red now).

**Gate:** touched files 158 pass / 0 fail; `bun run lint` clean; `bun run typecheck`
clean. Full `bun run test` not run by this review.
**Mutations (reverted, tree clean):** port-closed guard → `if (!replied.ok)`: T3
red. Click `return refused` removed: T1 + 2 B5 tests red. Non-vacuous.
**Attacks with no finding:** gate ordering / single broker (no ask moved; T1 pins
it); privacy scan of the diff (no IP/host/user/key path); old-extension wording
(no `outcomes` → today's text); watcher cleanup (`finally w.stop()` on every path).
**Unverified:** SPA `pushState` clicks — if Chrome sends a `url` change with no later
`complete`, every such click waits the full 8 s and says «still loading»; check in the
live run. Live use not yet recorded (stays `execution`).

### Round 2

*— claude-opus-5-5, 2026-12-11*

**Verdict: APPROVE** (code). R1 MEDIUM fixed: `ops.js:286` now treats an error
reply as acted only when it matches `PORT_CLOSED` (`ops.js:34`) AND the tab
navigated or went away; every other error stays the page's refusal. New test
`ops.test.ts:719` (refusal + concurrent navigation → the refusal, no settle/load
wait, no leak). Mutation: guard forced past `PORT_CLOSED` → that test red; reverted,
tree clean. No regression: the port-closed + navigation test still passes; `fail()`
always sets a string `error`, so `.test()` cannot see `undefined`. Gate: touched
files 159 pass / 0 fail; lint clean; typecheck clean (full `bun run test` not run
here). Still open, not a code finding: the SPA `pushState` 8 s wait and live use
(task stays `execution` until the owner's Chrome run is recorded).
