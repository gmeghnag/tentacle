# feat/browser-act — the browser group acts on the agent's own tabs (slice B5, delta)

> **Status:** implementation (APPROVED — orchestrator decisions below, owner delegated 2026-12-01 18:20 «sì lancia»)
> **Branch:** `feat/browser-act`
> **Size:** M · **Blast:** load-bearing (the browser permission path + the closed-tab reopen gate) · **Suited:** strong model executes; mandatory fresh-context Review red-teaming the single-broker and pod-not-trusted rules
> **Changelog:** `changelog.d/browser-act.added.md`

## Context

*— claude-opus-5-5, 2026-12-01*

**Why.** Owner, 01/12: on the phone (a `serve` session, local Qwen) the agent
hit a cookie-consent wall on stooq.com and said «I can't click it». The TODO
item asks for B5 of `docs/feat/browser-inspect.md`: click / type / scroll on the
agent's own tabs, consequential actions through the single broker unless
`/browser auto`, `browser_close`, reopen of an own tab the user closed, Mac/phone
parity, never in a pod or a sub-agent.

**What the code already has (verified on this branch, = `main` 9250b6ed).**
Most of that scope was built in B5/B5b of `browser-inspect` and is on `main`:

- `browser_click`, `browser_type`, `browser_close` exist
  (`packages/tools/src/browser.ts:54-56`, probe → classify → ask → act at
  `:676`, close at `:835`) and are members of the `browser` group
  (`packages/core/src/tool-groups.ts:37-39`).
- The classifier is a pure, tested module: `classifyAction`
  (`packages/browser/src/classify.ts:121-149`) — form submit, destructive /
  payment lexicon (payment = `hard`), new registrable domain, first action on a
  handed-over tab, password / card typing (`hard`).
- The ask goes through the session's ONE broker: `gate()` raises
  `kind: "browser_action"` via the injected `ask` (`browser.ts:348-387`), wired
  to `permissions.request` (`packages/cli/src/wiring.ts:1551`).
- `/browser auto`: the daemon answers an eligible ask (`browserAuto`, never on
  a `hard` verdict, `browser.ts:372`) only when the live switch says `auto`
  (`packages/core/src/permission.ts:523-527`, used at
  `packages/daemon/src/hosted-session.ts:2019`).
- Parity / exclusions: the worker (`packages/cli/src/worker.ts:422`) and
  `serve` (`packages/cli/src/serve.ts:677`) pass the same toolset to
  `buildAgent`; a pod daemon passes none (`wiring.ts:1568-1570`); a child agent
  never gets a browser tool (`packages/agent/src/subagent.ts:561`,
  `BROWSER_TOOL_NAMES`, `browser.ts:59-69`).
- A closed tab whose last URL is known is reopened (`onTab`,
  `browser.ts:311-341`) — for own AND handed-over tabs alike.

**What is actually missing (the delta this task builds).**
1. **`browser_scroll`** — no tool, no hub op (`packages/browser/src/link-schema.ts:91-170`
   has no `scroll`), no page op (`apps/browser-extension/src/page.js:525-528`).
2. **Reopen rule.** Owner (this task): «a tab the user handed over and then
   closed stays closed». Today `onTab` reopens any remembered tab
   (`browser.ts:322-323`: the only conditions are a known URL and a closed-tab
   error), so a handed-over tab the user closed is reopened (after an ask).

**The stooq evidence does not point at a missing click tool.** Two facts:
- The repro below shows the `browser` group already contains `browser_click`,
  and consent buttons («Accept all», «Accetta tutto», «Consent») do not even
  ask; only «Confirm choices / Conferma le scelte» asks (lexicon `confirm`).
- The owner's phone profile in `~/.config/tentacle/config.jsonc:29` sets
  `"tools": { "enabled": { "desktop": true } }` only; the browser group is
  default-off unless `tools.enabled` names it
  (`tool-groups.ts:66-71`, applied at `wiring.ts:1571-1577`). So in that
  session NO browser tool was offered — the agent most likely looked through the
  desktop tools. Separately, `docs/eval/browser-efficiency.md:288` measured that
  today the model can click all of a consent wall's buttons on only 3/23 pages
  (overlays / iframes: slice E6 there), which no tool added here fixes.
  Both are reported to the owner (finding below); neither is code of this task.

**Repro** (2026-12-01, run from the worktree root:
`bun /Users/gmeghnag/tentacle/.tentacle/tmp/browser-act/repro.ts`):

```ts
import { classifyAction } from "@tentacle/browser";
import { TOOL_GROUPS } from "@tentacle/core";

const visited = new Set(["stooq.com"]);
const names = ["Consent", "Accept all", "Accetta tutto", "Do not consent",
  "Manage options", "Confirm choices", "Conferma le scelte"];
for (const name of names) {
  const v = classifyAction({ kind: "click",
    facts: { tag: "button", name, submits: false } as never, visited });
  console.log(JSON.stringify(name), v.ask ? `ASK ${v.reasons.join(";")}` : "no ask");
}
console.log("browser group:", (TOOL_GROUPS.browser ?? []).join(","));
```

```
"Consent" no ask
"Accept all" no ask
"Accetta tutto" no ask
"Do not consent" no ask
"Manage options" no ask
"Confirm choices" ASK control named “Confirm choices” (destructive / payment wording)
"Conferma le scelte" ASK control named “Conferma le scelte” (destructive / payment wording)
browser group: browser_tabs,browser_open,browser_read,browser_shot,browser_net,browser_console,browser_click,browser_type,browser_close
```

No `browser_scroll` in the group — the capability gap this task closes.

## Implementation

*— claude-opus-5-5, 2026-12-01*

**APPROVED** (orchestrator, on the owner's delegation). No choice below weakens
an AGENTS §7 rule: scroll never asks and touches nothing outside the page's
viewport; the reopen change only REMOVES a path (handed-over tabs).

#### Orchestrator decisions

- **OD1 — scope = the delta.** Build `browser_scroll` and the handed-over reopen
  rule; do not rebuild click/type/close/auto (on `main`, cited above). Recommended
  because re-doing built, reviewed code is pure risk.
- **OD2 — scroll never asks**, on own or handed-over tabs, in any mode
  (browser-inspect §5 «Never asks: … scrolling»). It is still a `write` on the
  tab's resource key so it never interleaves with a click on the same tab.
  The decision lives in the classifier (`kind: "scroll"` → `{ask:false}`), so
  the policy has one tested home; the tool still calls `classifyAction` + `gate`
  like every action (a future rule change is one line in a pure module).
- **OD3 — "own" is structural, not a flag.** A tab is reopenable only if this
  toolset saw it as the session's OWN: the tab id an `open` returned, a reopen's
  fresh id, or a `browser_tabs` entry with `handedOver !== true`. A tab seen
  handed over (a `tabs` entry or a click/type probe with `handedOver: true`) is
  removed from that set for good. A tab this session never saw stays the hub's
  refusal (unchanged). Recommended over trusting the closed-tab error text,
  which does not say who owned the tab.
- **OD4 — a closed handed-over tab is an ordinary error with a clear message**:
  «tab N was handed over by the user and they closed it — it stays closed;
  `browser_tabs` lists the current ones». Not reopened, no ask.
- **OD5 — the stooq evidence goes back to the owner, not into code**: enabling
  the browser group on the phone profile is the owner's config call
  (`tools.enabled.browser`), and consent walls in overlays / iframes are
  browser-efficiency E6. This task writes no config.
- **OD6 — no protocol note.** `HubOp` is the browser link's schema
  (`@tentacle/browser`), not `@tentacle/protocol`; no `session/update` or
  permission-wire change.

### Load-bearing assumption

**A new browser tool added to `BROWSER_TOOL_NAMES` and the `browser` group is,
with no further wiring, offered on the worker and `serve` alike, default-off,
never to a child agent and never in a pod.** Proven:
`wiring.ts:1545-1555` registers every tool `options.browser.tools(…)` returns,
with the ONE broker's `ask`; `wiring.ts:1571-1577` turns the whole group off
unless `tools.enabled` names it (`browserDefaultOff`, `tool-groups.ts:66-71`,
which reads `TOOL_GROUPS.browser`); `subagent.ts:561` drops every name in
`BROWSER_TOOL_NAMES`; a pod daemon passes no `options.browser`
(`wiring.ts:1569-1570` comment; `serve.ts:677` / `worker.ts:422` are the only
`browserToolsetOf` callers, `rg -n browserToolsetOf packages`). So scroll MUST
be added to both lists — a test pins that they are equal.

### Preconditions

- The hub forwards any `HubOp` with a `tab` through its ownership check and
  special-cases only `open` (adds the tab) and `click`/`type` (handed-over fact,
  `markActed`) — `packages/cli/src/browser-host.ts:272-287`. `scroll` needs no
  `markActed` (it never asks, OD2).
- The extension dispatches page ops by `kind` to `page.js`
  (`apps/browser-extension/src/ops.js:434-439` → `page.js:525-528`); an unknown
  op is a clean failure (`ops.js:450`, `page.js:529`), so an old extension
  answers `scroll` with «unknown op» / «unknown page op», never a crash.
- `browser_tabs` already reports `handedOver` per tab (`ops.js:241`, read at
  `browser.ts:405-409`); a click/type probe carries the hub's `handedOver`
  (`browser-host.ts:282-283`).
- Untrusted framing: every page-derived result goes through `clean(s, …)` / the
  `NOT_FROM_USER` framing and the session's redactor (`browser.ts:257`, `:339`,
  `:395`). Scroll's result is numbers + the masked URL only.

### Design

1. **Pure core** (`@tentacle/browser`):
   - `link-schema.ts`: `HubOp` gains
     `{op:"scroll", sessionUid, tab, to?: "down"|"up"|"top"|"bottom", pages?: number (0.1–10), ref?: string}`.
   - `classify.ts`: `ActionInput` gains `kind: "scroll"`; `classifyAction`
     returns `{ask:false, hard:false, reasons:[]}` for it, even on a
     handed-over first action (OD2).
2. **Extension**: `ops.js` routes `case "scroll"` to
   `pageOp(msg.tab, {kind:"scroll", …msg})`; `page.js` `scroll(msg)`: with `ref`
   → the ref's element `scrollIntoView({block:"center"})`; else
   `document.scrollingElement.scrollBy` / `scrollTo` by `pages × innerHeight`
   (default `to:"down"`, `pages:1`). Reply `{y, maxY, moved, atTop, atBottom}`.
   `moved: 0` is reported honestly (an inner-scroller SPA: the tool says «the
   page did not move — scroll to a `ref` inside the scrolled area»).
3. **Tool** (`packages/tools/src/browser.ts`): `BROWSER_SCROLL_TOOL_NAME =
   "browser_scroll"`, added to `BROWSER_TOOL_NAMES` and to
   `TOOL_GROUPS.browser` (`tool-groups.ts`). `permission: "none"`,
   concurrency `{mode:"write", resource:"browser:tab:<id>"}`, runs through
   `onTab` (so an own closed tab is reopened, OD3), then `classifyAction` +
   `gate` (a no-op by OD2). Result: «scrolled tab N to y/maxY (P%), at bottom»
   — then `browser_read` to see it. An «unknown op scroll» / «unknown page op»
   reply becomes «this extension predates browser_scroll — run `tentacle browser
   setup` and reload the extension». *(Corrected during Execution (D1): the
   plan first said `browser install`; the real verb is `browser setup`,
   `packages/cli/src/browser-install.ts:433`.)*
4. **Reopen rule** (`browser.ts`): a per-session `own` set (beside `lastUrls`,
   `:263`): add on `open` reply tab, on the reopen's `fresh` id, on a `tabs`
   entry with `handedOver !== true`; delete (and remember in `handed`) on a
   `tabs` entry or probe with `handedOver: true`. `onTab` reopens only when
   `own(s).has(current)`; a closed tab in `handed` returns OD4's message; the
   rest of `onTab` (gate on an unvisited domain, alias, note) is unchanged.
   `browser_close` on an own tab keeps today's behaviour (a later op reopens it;
   owner B5 addition 2, no exceptions for own tabs).

### Files (dependency order)

1. `packages/browser/src/link-schema.ts` — `scroll` op.
2. `packages/browser/src/classify.ts` — `kind: "scroll"`.
3. `packages/core/src/tool-groups.ts` — `browser_scroll` in the group.
4. `apps/browser-extension/src/ops.js`, `apps/browser-extension/src/page.js` — the op.
5. `packages/tools/src/browser.ts` — the tool, `BROWSER_TOOL_NAMES`, the own/handed sets, `onTab` rule.
6. `changelog.d/browser-act.added.md` — one bullet: `browser_scroll`, and a
   tab the user handed over and then closed stays closed.

No daemon / client / cli / tui / mobile file: no wire, ask kind or surface
changes (the `browser_action` kind, its options and `/browser auto` are reused
as-is). `cli/src/browser-host.ts` is unchanged unless the executor finds its
ownership check does not cover a new op (then STOP and amend this plan).

### Failure modes

- **Old extension / old native host** (version skew): «unknown op» or a hub
  `HubOp` parse refusal → the tool's reinstall message; nothing moves.
- **Tab closed by the user, own** → reopened (ask only for an unvisited domain,
  as today), then scrolled; the note says scroll state is lost.
- **Tab closed by the user, handed over** → OD4 error, no reopen, no ask.
- **Tab handed over, never seen as such by this toolset, then closed** → its URL
  is unknown or it is not in `own` → not reopened (the hub's refusal stands).
  Converges to "stays closed": the safe direction.
- **Daemon restart**: `own` is in-memory like `lastUrls` → empty → nothing is
  reopened until re-seen (as today).
- **`ref` stale** (page changed) → the page op's existing unknown-ref error.
- **Inner-scroller page** → `moved: 0`, said honestly (debt: no inner-scroller
  pick).
- **Concurrent click + scroll on one tab** → serialized by the `write` key.
- **Sub-agent / pod**: excluded structurally (load-bearing assumption); pinned
  by a test.

### Tests (red first; each with its mutation)

- `packages/browser/test/classify.test.ts`: scroll never asks, also with
  `firstOnHandedOver: true` (red: kind unknown → falls through; mutation: scroll
  returns `ask:true`).
- `apps/browser-extension/test/page.test.ts`: scroll down/top/bottom/ref on the
  fake DOM moves `scrollingElement` and reports `atBottom` / `moved` (red: unknown
  page op; mutation: ignore `pages`).
- `apps/browser-extension/test/ops.test.ts`: `scroll` routes to the page op.
- `packages/tools/test/browser-actions.test.ts`:
  - scroll sends `HubOp.parse`-valid `scroll` and never calls `ask` (spy) even on
    a handed-over tab;
  - an own tab closed → reopened then scrolled (note present);
  - **a handed-over tab (seen via `tabs` with `handedOver:true`) closed → OD4
    error, `open` never called, `ask` never called** (red on `main`: today it
    reopens; mutation: drop the `own` check);
  - a tab seen own then later reported handed over → not reopened;
  - «unknown op scroll» reply → the reinstall message.
- `packages/core` / `packages/tools` test: `TOOL_GROUPS.browser` equals
  `BROWSER_TOOL_NAMES` as sets (mutation: drop scroll from one list).
- `packages/cli/test/browser-tools-wiring.test.ts`: with the group enabled,
  `browser_scroll` is registered and enabled; without it, it is off.
- `packages/agent` subagent test: a child never receives `browser_scroll`.

Gate: narrow files per slice, then `bun run check` (AGENTS §4).

## Execution

*— claude (exact model id not exposed by this harness), 2026-12-01*

**Repro re-run before any edit** (`bun .tentacle/tmp/browser-act/repro.ts`): same
output as Context — `"Confirm choices"` / `"Conferma le scelte"` are the only
askers, and `browser group:` lists nine tools, **no `browser_scroll`**. The
capability gap is real, so the task is not stale.

**Load-bearing assumption re-verified**: `rg -n browserToolsetOf packages` →
only `cli/src/serve.ts:677` and `cli/src/worker.ts:422`; `wiring.ts` registers
every tool the set returns and applies `browserDefaultOff`, which reads
`TOOL_GROUPS.browser`; `subagent.ts:561` drops `BROWSER_TOOL_NAMES`. So the name
must be in BOTH lists — now pinned by tests in `browser-actions.test.ts`,
`browser-tools-wiring.test.ts`, `subagent-browser.test.ts`.

### As built, in order (red before green at each slice)

1. `packages/browser/src/classify.ts` — `kind: "scroll"` returns
   `{ask: false, hard: false, reasons: []}` as an early return (comment cites
   OD2). Red first: with `firstOnHandedOver: true` the old code answered
   `ask: true, reasons: ["first action on a tab the user handed over"]`.
2. `packages/browser/src/link-schema.ts` — `HubOp` gains
   `{op: "scroll", sessionUid, tab, to?: down|up|top|bottom, pages?: 0.1–10,
   ref?}`.
3. `apps/browser-extension/src/page.js` — `scroll(msg)`: `ref` →
   `scrollIntoView({block:"center", inline:"nearest"})`; else `scrollTo` on
   `document.scrollingElement` by `pages × innerHeight` (target clamped to
   `[0, max]`, default `down`/`1`). Reply `{y, maxY, moved, atTop, atBottom}`,
   rounded, from `scrollTop`/`scrollHeight`/`innerHeight`; no DOM at all → a
   clean `error`. `ops.js` — `case "scroll": return pageOp(msg.tab,
   {kind:"scroll", ...msg})`. Red first: 3 failing (unknown page op).
4. `packages/tools/src/browser.ts` — `BROWSER_SCROLL_TOOL_NAME`, in
   `BROWSER_TOOL_NAMES` (before `browser_close`); `createScrollTool`:
   `permission: "none"`, concurrency `tabKey("write")`, runs through `onTab` →
   `classifyAction({kind:"scroll"})` + `gate` (a no-op) → the op; the reply is
   `scrolled tab N to y/maxY (P%)` + `· at top/at bottom` + a `browser_read`
   pointer; `moved: 0` with no `ref` says the page did not move (an inner
   scroller). `own`/`handed` sets beside `lastUrls`, marked on `open`'s reply,
   on the reopen's fresh id, on `tabs` entries and on click/type PROBES; `onTab`
   reopens only when `own(current)`, and a `handed` tab gets OD4's message.
5. `packages/core/src/tool-groups.ts` — `browser_scroll` added at the same
   position (the equality test compares order, not sets).

### Drift from the Implementation

- **D1** — the reinstall message says `tentacle browser setup`
  (`packages/cli/src/browser-install.ts:433`), not the plan's `browser install`.
  Plan text corrected above.
- **D2** — one file outside the plan's list:
  `packages/client/test/browser-status-view.test.ts:29` hardcoded the nine tool
  names as «every browser tool off»; `browser_scroll` made `browserOffered`'s
  all-off case still `true` (1 failing test). Added the name — fixture only, no
  production code, no daemon/client behaviour changed.
- **D3** — `handed`/`own` are marked by the click/type PROBE too, not only by
  `browser_tabs`, which is what OD3 asks ("a click/type probe with
  `handedOver: true`"). It has its own test; a mutation proves it.
- **D4 (limit, not fixed)** — the plan's failure mode «hub `HubOp` parse
  refusal → the tool's reinstall message» is not reachable: an old hub destroys
  the socket (`browser-host.ts:415`) instead of answering. The tool maps the
  extension-side skew (`unknown op scroll` / `unknown page op scroll`), which is
  the realistic one (host and daemon ship in the same binary). An old host shows
  as a plain link error; nothing moves either way.
- `apps/mobile/test` cannot run in this worktree (`Cannot find module
  '@tentacle/core'` — the mobile workspace is not installed here, pre-existing).

### Mutations (each applied to the narrow test file, then restored; every one killed a test)

| mutation | failing test(s) |
| --- | --- |
| drop the `own` check in `onTab` | handed-over-closed stays closed; seen own then handed over |
| `classifyAction` scroll → `ask: true` | scroll never asks; handed-over-closed |
| drop `browser_scroll` from `TOOL_GROUPS.browser` | the group has the ten tools |
| drop the version-skew branch | the reinstall message |
| `tabs` path marks a handed-over tab `own` | handed-over-closed; seen own then handed over |
| probe marks a handed-over tab `own` | a tab a probe reported handed over, then closed |
| extension `pages` forced to `1` | page.test: pages scales the step |

### Narrow runs (the gate is the orchestrator's)

- `bun test packages/tools/test/browser-actions.test.ts
  packages/tools/test/browser.test.ts packages/browser/test
  packages/cli/test/browser-tools-wiring.test.ts
  packages/cli/test/browser-install.test.ts
  packages/agent/test/subagent-browser.test.ts apps/browser-extension/test`
  → **218 pass, 0 fail**.
- `bunx biome check` on every touched file → clean.
- `bunx tsc --noEmit -p packages/{tools,browser,core}/tsconfig.json` → no error
  from this change (only the packages/tools config's pre-existing TS2307
  `@tentacle/protocol` resolution noise).
- Changelog: `changelog.d/browser-act.added.md`. No `protocol.d/` note (OD6:
  `HubOp` is not the wire schema) and `protocol.json` needs no regeneration —
  no `@tentacle/protocol` schema changed.

### Fix round 1

*— deepseek (DeepSeek-V4.1-Flash), 2026-12-01*

Review finding #1 (HIGH) FIXED. Root cause: `probe` treated the hub's probe flag
as a lasting ownership fact in BOTH directions, but the flag is "handed over AND
not yet acted on" (`Ownership.markActed` spends it), so the second action's
`handedOver:false` put an acted-on handed-over tab back in `own` and a user close
reopened it.

- `packages/tools/src/browser.ts:739-746` — the flag is now authoritative one
  way only: `true` → `markHanded`; `false` → `markOwn` ONLY if the tab is not
  already in `handed` (the set is a one-way ratchet, OD3 "out of `own` for
  good"). No other code path touched; the hub (`ownership.ts`) is unchanged —
  the alternative fix (a second, lasting hub fact) would have changed the wire
  and `browser-host.ts` for the same result.
- `packages/tools/test/browser-actions.test.ts:326-358` — new regression test,
  "a handed-over tab acted on twice stays closed when the user closes it": the
  fake hub models `markActed` (probe `true`, then `false`); read learns the URL
  (so a reopen is possible at all), click #1 asks and acts, click #2 probes
  `false`, then the user closes → **opens 1 where 0 expected** on the old code
  (the red run, on the property, not on an import), 0 after the fix.
- Mutations (each applied, narrow file run, then restored from
  `.tentacle/tmp/browser-act/browser.ts.fixed`): `else if (!handed(s).has(…))`
  → `else markOwn(…)` (i.e. the pre-fix line) → the new test is the only failure
  (21 pass / 1 fail). Both sides of the new branch are exercised: `true` by the
  existing probe test, `false`+not-handed by every probe on an opened tab.
- Narrow runs after the fix: `browser-actions` + `browser` + `browser-switches`
  + `cli/test/browser-host` + `packages/browser/test` → **138 pass, 0 fail**;
  `browser-tools-wiring` + `browser-install` + `subagent-browser` +
  `apps/browser-extension/test` → **115 pass, 0 fail**; `bunx biome check` on the
  two files → clean. The full gate is the orchestrator's (not run here).

### Fix round 1 (round-55/56 MEDIUM)

*— claude-opus-5-5, 2026-12-01*

Review finding (MEDIUM, open since round 55) FIXED. Root cause: `probe` inferred
ownership from a NEGATIVE fact. The hub outlives the daemon, so its probe flag is
`false` both for "the user handed this over, already acted on" and for "never
ours", while a restarted toolset's `own`/`handed` sets are empty — so the next
probe made a handed-over tab own and a user close reopened it (OD3/OD4).

- `packages/tools/src/browser.ts:745` — `probe` now only ever calls
  `markHanded` (on `handedOver === true`); the `else … markOwn` branch is gone.
  Ownership comes only from `browser_open` (`:522`), a reopen (`:378`) or a
  `tabs` entry (`:458`, the extension's lasting flag, `ops.js:241`). Drift from
  Implementation: the plan had a probe's `false` create ownership; the negative
  fact carries no information, so a never-seen tab now converges to "stays
  closed" (the hub's D1 refusal), the plan's safe direction.
- `packages/tools/test/browser-actions.test.ts:362-388` — new regression test,
  "after a daemon restart, a probe's `false` does not make a tab own": a FRESH
  toolset (the restart) over a hub whose flag is already spent `false`; read
  learns the URL (a reopen is possible at all), click probes `false`, the user
  closes → **opens 1 where 0 expected** on the old code (red on the property,
  not on an import), 0 after the fix.
- Mutations, each applied then reverted by hand (never `git`): (a) restore
  `else if (!handed(s).has(op.tab)) markOwn(s, op.tab)` → only the new test red
  (22 pass / 1 fail); (b) `if (r.handedOver === true) void 0;` (drop the `true`
  branch) → the two probe-`true` tests red (21 pass / 2 fail), so both sides of
  the single remaining branch are pinned.
- Narrow runs: `browser-actions` + `browser` + `browser-switches` → **51 pass,
  0 fail**; `packages/browser/test` + `cli/browser-{tools-wiring,host,install}` +
  `agent/subagent-browser` + `apps/browser-extension/test` → **203 pass, 0 fail**;
  `bunx biome check` on the two files → clean; `tsc -p packages/tools` → only the
  config's pre-existing `@tentacle/protocol` TS2307 noise. The full gate and
  e2e (no mobile file touched) are the orchestrator's, not run here.

## Review

*— claude-opus-5-5, 2026-12-01* (fresh context; same model family as the planner, different from the executor)

**Verdict: REQUEST-CHANGES**

1. **HIGH — a handed-over tab becomes "own" after its first action, so a user close is reopened** (`packages/tools/src/browser.ts:740-742`). The hub's probe flag is `ownership.isHandedOver` = "handed over AND not yet acted on" (`packages/browser/src/ownership.ts:12,83`, cleared by `markActed` at `packages/cli/src/browser-host.ts:285`). So: user hands over tab 5 → `browser_click` (probe `handedOver:true` → `markHanded`, ask, act → hub `markActed`) → a 2nd `browser_click` (probe `handedOver:false` → `markOwn(5)`) → the user closes tab 5 → any op REOPENS it. That defeats OD3/OD4, the core of the delta. The extension's `tabs` flag (`ops.js:241`) stays true, so the two sources disagree; the plan's premise "a probe carries the hub's handed-over fact" (Preconditions) is TRUE, but the fact means "first action pending", not "handed over". Repro (`.tentacle/tmp/browser-act/repro-acted.test.ts`, the real toolset with hub semantics faked): `opens 1` where 0 is expected → FAIL. Fix direction: a probe may only ever `markHanded` (never `markOwn`), or the hub reports a lasting handed-over fact separately from "first action pending"; add this sequence as a test.

**Gate (narrow + static):** 7 touched test files 112 pass / 0 fail; `bun run lint` clean; `bun run typecheck` clean. Full `bun run test` not run.
**Mutation:** `onTab` own check disabled → 3 OD3/OD4 tests red; reverted, `git status` clean.
**Attacks tried:** (a) acted-on handed-over tab then closed → FOUND #1; (b) single broker: scroll uses the same `limits.ask` as click/type, no new broker → holds; (c) sub-agent/pod: scroll is in `BROWSER_TOOL_NAMES` = `TOOL_GROUPS.browser` (test-pinned), so it inherits the existing filter/default-off → holds; (d) version skew: `UNKNOWN_OP` maps an old extension's reply to the setup message → holds.
**Executor:** honest Execution notes, plan followed; the missed case is a semantic one the plan shared.

### Round 55

*— claude-opus-5-5, 2026-12-01*

**Verdict: REQUEST-CHANGES**

- Round-1 HIGH **fixed for the case it named**: `packages/tools/src/browser.ts:746` no longer re-owns a tab already in `handed`. New test (`browser-actions.test.ts:330`) is non-vacuous: restoring `else markOwn(s, op.tab)` turns it red (1 fail); reverted, `git status` clean. The round-1 repro now passes (`opens 0`).
1. **MEDIUM — same hole, different entry: a probe's `false` still CREATES ownership** (`browser.ts:746`). The hub (native host) outlives the daemon, so its `markActed` state persists across a daemon restart while `own`/`handed` reset. Sequence: user hands over tab 5, agent acts once, daemon restarts; `browser_read` (learns URL) → `browser_click` (probe `handedOver:false`, tab not in `handed` → `markOwn`) → user closes tab 5 → reopened. Repro `.tentacle/tmp/browser-act/repro-restart.test.ts`: `reopened https://a.test/ as tab 9`, `opens 1`. The executor's own comment says `false` "proves NOTHING about ownership", yet it still grants it. Fix: a probe only ever `markHanded`; ownership comes solely from `open` / reopen / a `tabs` entry (the extension's lasting flag, `ops.js:241`). A tab never seen own then converges to "stays closed", the plan's safe direction.

**Gate:** 7 touched files 113 pass / 0 fail; `bun run lint` clean; `bun run typecheck` clean.

### Round 56

*— claude-opus-5-5, 2026-12-01* (fresh context; same model family as the planner; executor deepseek)

**Verdict: REQUEST-CHANGES**

1. **MEDIUM — round-55 finding still open, no code change since** (`packages/tools/src/browser.ts:746`, `else if (!handed(s).has(op.tab)) markOwn(s, op.tab)`). HEAD's last commit only touches the doc. The round-55 repro `.tentacle/tmp/browser-act/repro-restart.test.ts` (it imports this worktree's `browser.ts`) still FAILS: `Expected length: 0 / Received length: 1` opens. A handed-over tab that was acted on before a daemon restart is made "own" by its next probe, and the user's close then reopens it. That breaks OD3/OD4. Fix as in round 55: a probe only ever calls `markHanded`. Ownership comes only from `open`, a reopen, or a `tabs` entry (`ops.js:241`, the lasting flag). Then add the restart sequence as a test, red before the fix.

**Gate:** the 7 touched test files: 113 pass / 0 fail; `bun run lint` clean (3057 files); `bun run typecheck` clean. Full `bun run test` and e2e were not run: the diff touches no mobile file.
**Mutation:** not re-run this round (the harness blocked the temporary edit); round 55 had shown the OD3 test red when the code was reverted.
**Attacks tried:** (a) restart then probe re-owns the tab: still FOUND (#1). (b) extension `tabs` flag after a service-worker restart: `!s?.tabs.has(id)` ⇒ `handedOver:true`, which fails safe: holds. (c) single broker: scroll uses the same `limits.ask` through `gate`: holds. (d) sub-agent/pod: `TOOL_GROUPS.browser` = `BROWSER_TOOL_NAMES`, pinned by a test: holds.

### Round 2

*— claude-opus-5-5, 2026-12-01* (fresh context; same model family as the planner; executor deepseek)

**Verdict: PASS**

- Round-56 MEDIUM **fixed**: `packages/tools/src/browser.ts:747`. A probe now only ever calls `markHanded`; ownership comes only from `open`, a reopen or a `tabs` entry. Both earlier repros now pass (`repro-restart`, `repro-acted`).
- **Mutation:** with `else if (!handed(s).has(op.tab)) markOwn(s, op.tab)` restored, the new test (`browser-actions.test.ts:365`) FAILS (22 pass / 1 fail). With it reverted, `git status` is clean.
- **Regression check:** an own tab seen before a daemon restart is no longer reopened until `browser_open` / `browser_tabs` sees it again. That is the plan's "stays closed" direction (Failure modes: daemon restart), not a regression. No other path called `markOwn` from a probe.
- **Gate:** the 7 touched test files: 114 pass / 0 fail; `bun run lint` clean (3057 files); `bun run typecheck` clean. Full `bun run test` not run.
