# feat/generic-ask-web — The web client draws the same ask (read-only)

> **Status:** implementation (APPROVED, owner delegated the details 2026-12-17)
> **Branch:** `feat/generic-ask-web`
> **Type:** feat · **Size:** S · **Blast:** contained · **Suited:** Sonnet executes, standard in-context Review
> **Changelog:** `changelog.d/generic-ask-web.changed.md` — «The browser shows what a pending approval offers (its choices and, for a risky one, the risk), still answered only on the phone.»
> **Parent:** `docs/feat/generic-ask.md` (slice **S7**). The shared design (wire shape D1, drawing by fields D3, forward-compat D4, danger D7, who writes labels D8) and the owner answers Q1–Q5 are decided THERE and are not re-decided here. S1–S6 are merged (`git log`: `feat/generic-ask-questions` is the last).

## Context

*— claude-sonnet-5-5, 2026-12-18*

Today the browser shows ONE line per pending ask, «Waiting for approval on
your phone», plus the tool words and the asker line
(`apps/web/src/web-asks.ts:15-24,61-67`, `apps/web/src/transcript/Rows.tsx:107-125`).
It never says what is being offered. For the generic ask that is a loss: a
risky container share (parent D9, owner Q4: everything confirmable through the
danger step) would show the same line as «Allow once», and the person at the
computer cannot tell they must take out the phone for a RISK.

Slice S7 (parent § Migration, row S7): the web draws the pending ask
**read-only** — its options as the other clients lay them out, a danger option
with its risk sentence — and says «Answer on your phone». It **still never
answers**. That is a trust rule, not a gap: the browser's grant is read +
chat, and `session/resolve_permission` is not in its allowlist
(`packages/daemon/src/web-allowlist.ts:44-55`: «Never answers an ask (phone
only, eval D1)»); a per-browser opt-in to auto-accept is a separate task
(`feat/web-grant-auto-accept`, TODO.md). Nothing here adds a button.

Owner decisions honoured (parent § Owner questions), as they touch this slice:
- **Q1** danger = variant A, the risk sentence is the daemon's, built from
  inspected facts: the web draws `danger.risk` verbatim (sanitized), never a
  web-side text for it.
- **Q2** one English wording everywhere: the web draws the daemon's `name`,
  it keeps no label table.
- **Q3** `question_request` is folded in (S6, merged): a remote agent's
  question is an ordinary `permission_request`
  (`packages/protocol/src/permission.ts:148-150`), so the web draws it by the
  same path (a reply-role option, no allow).
- **Q4** everything confirmable via the danger step — no web-side refusal
  wording; the web only shows what the daemon offered.
- **Q5** lock-screen quick share stays for a normal container; irrelevant to
  the web (it has no quick answer), shown only as an ordinary option.

**Repro (feature missing), to run on `main` before any edit:** in
`.tentacle/tmp/generic-ask-web/repro.ts` call `createWebAsks(...).requester(req, {requestId, signal, ask})`
with an `AskView` holding an allow, a deny and a danger option (the shape of
`packages/protocol/src/permission.ts:56-82`); print `asks.rows()[0]`. Expected
today: the row has `id, kind, words, asker, origin` and **no field carrying the
options or the risk** (`web-asks.ts:61-67`). The executor pastes the output here.

## Implementation

*— claude-sonnet-5-5, 2026-12-18 — **APPROVED** (owner delegated the details; no §7 trust rule is weakened, see Orchestrator decisions)*

### Load-bearing assumption

**The browser's requester receives the drawable options, and drawing them cannot
make the page answer.** Both halves are in the source:
1. The client router emits, with each prompt, `ask: askViewOf(update, hostDesktop)`
   (`packages/client/src/permission-router.ts:554`): the options this client can
   draw in the daemon's order, `undrawn` and the reply words
   (`:175-196`). The broker hands them to the requester as
   `PermissionRequestOptions.ask` (`packages/core/src/permission.ts:386-391,524`).
   `createWebAsks`' requester is that requester (`web-session.ts:257`), and it
   ignores `options.ask` today.
2. The requester's promise settles ONLY on its signal's abort, with `DISMISSED`
   (`web-asks.ts:70-79`), and the daemon refuses the method for a `web`
   principal (`web-allowlist.ts:34-55`). This slice adds fields to the row and
   no code path that resolves with an answer.

If (1) failed (the web's broker not given `ask`), the plan stops and is fixed.
The executor proves it first with the Repro (`ask` is defined in the requester's
second argument for an update carrying options).

### Preconditions

- Single broker: the page has ONE `PermissionBroker` whose requester is
  `asks.requester` (`web-session.ts:253-257`). Unchanged.
- `askLayout(view, ctx)` (`apps/mobile/src/ask-options.ts:84`) is a pure,
  React-free function over `AskView`: it sanitizes and bounds every label
  (`words`, `bounded`, `:42-50`), numbers duplicates (`labelsOf`, `:53-66`),
  places capsules/menu/danger by FIELDS (`:84-146`), and reports
  `nothingDrawable` and `undrawnNote` (`:73-81`). Reusing it is the parent's
  intent (D3: «one pure view-model per client») and the web already imports
  phone pure modules by relative path (`web-asks.ts:13` imports
  `../../mobile/src/tool-summary.ts`; `apps/web/test/phone-modules.test.ts:1-16`
  pins that such modules load in the web bundle graph). Its imports
  (`./ansi.ts`, `./display-text.ts`, `@tentacle/core` type, `@tentacle/protocol`)
  are not React Native. The executor confirms with the bundle test below.
- `drawable()` already dropped unknown roles and `requires` options before the
  view reaches the requester (router `:175-181`, parent D4), so the web never
  draws an option it cannot represent.
- The web allowlist and `UPDATE_CLASS.permission_request` (blocking, with the
  existing fallback) are unchanged: **no protocol change, no `protocol.d/` note.**

### Design

Additive, one pure module, one component edit.

1. **`apps/web/src/ask-view.ts` (new, pure):**
   `webAskView(ask: AskView | undefined): WebAskView | null` — `null` when the
   request carries no view (a local request: today's row only). Otherwise it
   calls `askLayout(ask, { leaseField: false })` (the web never edits a lease:
   `field: false` everywhere) and returns:
   ```ts
   interface WebAskView {
     choices: readonly string[];            // labels: capsules then menu, in the layout's order, as plain text
     danger: readonly { label: string; risk: string }[];
     note: string | null;                   // askLayout's undrawnNote («1 more option needs a newer tentacle»)
     nothingDrawable: boolean;
   }
   ```
   No new label, wording or placement rule lives here: labels, risk sentence
   and the «needs a newer tentacle» note are the layout's own; the only words
   the web adds are in `strings.ts` (below).
2. **`web-asks.ts`:** `AskRow` gains `view: WebAskView | null`; the requester
   sets `view: webAskView(options?.ask)`. Nothing else changes: same promise,
   same abort path, same row ids. `kind` stays `question` iff `req.kind ===
   "question"` (`:63`; the router's rebuilt request keeps the tool-derived
   kind, `permission-router.ts:239-245`).
3. **`Rows.tsx` `AskWaiting`:** under the existing head/words/asker lines draw,
   as **plain text, no `button`, no `role=button`, no handlers**:
   - `choices` as a list headed by a fixed web line;
   - each `danger` entry as its own block: glyph `⚠` (aria-hidden), the word
     `RISK` (carries the meaning: the owner is colour-blind, so no hue), the
     daemon's risk sentence, and the fixed web line «Confirm it on your phone:
     it needs a deliberate hold there»;
   - `note` when present;
   - when `nothingDrawable`: «This needs another device» in place of the list.
   The final line stays «Waiting for approval on your phone» / «Waiting for
   your answer on the phone» (`strings.ts:27-28`).
4. **`strings.ts`:** add `askChoices: "It can be answered with"`,
   `askRisk: "RISK"`, `askRiskPhone: "Confirm it on your phone: it needs a deliberate hold there"`,
   `askOtherDevice: "This needs another device"`. English only (Q2).
5. **`styles.css`:** two small classes next to `.ask` (`:454-473`): `.ask-choices`
   (list, muted) and `.ask-risk` (a left border + bold word `RISK`; no colour
   as the only carrier). No new colour tokens.
6. **Sidebar (`sidebar-view.ts:89-97`) untouched** — it counts `origin: main`.

What the web deliberately does NOT do: show a label for «quick», «lasting» or
«primary» (it has no answer to place), run the danger step, hold a gesture,
offer a reply field, or compute anything from `kind`/`human`.

### Orchestrator decisions

*(owner delegated; the recommended option is picked; none weakens a §7 rule)*

- **OD1 — reuse the phone's `askLayout` (relative import) vs copy it into
  `@tentacle/client`.** *Picked: reuse by relative import*, as `tool-summary.ts`
  already is. One layout, no copy to drift (the drift is the parent's whole
  point). If the bundle test shows it drags React Native in, the fix is to move
  the pure file to `packages/client` (a rename, contained) — decided then, not
  designed now.
- **OD2 — plain list of the options vs disabled buttons.** *Picked: plain text.*
  A disabled button reads as «almost clickable» and invites a future handler; a
  list cannot be wired by accident. The danger option is information («this one
  carries a RISK, confirm on the phone»), not a control.
- **OD3 — draw the options of a withdrawn / answered ask.** Not applicable: the
  row is removed on abort (`web-asks.ts:72-77`), as today.
- **OD4 — show lasting options (e.g. «keep updated», a session rule)?**
  *Picked: yes, as plain labels* — they are in `askLayout`'s menu and it is
  honest to show what the phone will offer. They are never answerable from here.

### Files

In dependency order (no protocol / daemon / client / cli file):
1. `apps/web/src/ask-view.ts` (new, pure)
2. `apps/web/src/web-asks.ts` (`view` on the row)
3. `apps/web/src/strings.ts`
4. `apps/web/src/transcript/Rows.tsx` (`AskWaiting`)
5. `apps/web/src/styles.css`
6. tests: `apps/web/test/ask-view.test.ts` (new), `apps/web/test/web-asks.test.ts`
   (extended), `apps/web/test/phone-modules.test.ts` (load `ask-options`),
   `packages/daemon/test/generic-ask-web-journey.test.ts` (new, the journey)
7. `changelog.d/generic-ask-web.changed.md`
8. `TODO.md`: tick S7 when merged (orchestrator).

### Failure modes

| Case | How it converges |
|---|---|
| The request has no `ask` (a local request) | `view: null` → today's row, unchanged. |
| An option with an unknown role / unknown `requires` | Already dropped by the router (`drawable`); `undrawn` counts it → `note` «1 more option needs a newer tentacle». The web draws nothing it cannot represent. |
| Nothing drawable (no allow, no deny) | `nothingDrawable` → «This needs another device»; the ask stays pending for other clients (parent D4); the web sends nothing, as always. |
| A pod writes a long / bidi / control-character label or risk sentence | `askLayout` bounds (80) and sanitizes labels (`:42-66`) and the risk sentence (`words`, `:94-97`); React escapes text; no `dangerouslySetInnerHTML`. Test below. |
| A hostile label that looks like a safe allow on a danger option | The danger option is drawn ONLY as danger (`askLayout:90-91`: «drawn ONLY as danger, whatever else it carries»), under the `RISK` word, never among `choices`. |
| Withdrawn / answered elsewhere / turn cancelled | The signal aborts → row removed (`web-asks.ts:72-77`). No stale row. |
| Disconnect / reconnect of the browser | Rows are in-memory and rebuilt from the daemon's re-raised `permission_request` on attach, as today; nothing persisted (`no-persist.test.ts` stays green). |
| Version skew (older daemon) | `PROTOCOL_VERSION` bump from S1 → clean `VersionMismatch` at `initialize` (parent § Failure modes); nothing new here. |
| A future change tries to make the web answer | Two independent walls stay: the requester has no answering path (test), the daemon allowlist refuses `session/resolve_permission` (`web-allowlist.test.ts` stays green). |

Cross-cutting rules crossed: **single broker** (the page's one broker is the
asker of these rows), **permission routing** (the web is never an answerer),
**auto-accept** (a web-started turn is never auto-answered:
`hosted-session.ts:2255` per TODO `feat/web-grant-auto-accept`; untouched),
**blocking-update class** (unchanged), **forward-compat D4** (via `drawable`/`undrawn`).

### Tests

Red before green (§9): each new assertion is first shown failing on `main`
(`row.view` is `undefined`), on the property's assertion and not an import error.

1. **`ask-view.test.ts` (pure):**
   - allow + deny + lasting + reply → `choices` in the layout's order, as the
     phone's `askLayout` returns them (same input, equal labels);
   - a danger option → in `danger` with its risk sentence verbatim, and NOT in
     `choices` (even if its `name` reads «Share»);
   - `undrawn: 2` → `note` plural; `nothingDrawable` (only unknown roles
     filtered) → `true`;
   - a label with bidi/control characters and 200 chars → sanitized and ≤ 80;
   - `undefined` view → `null`.
2. **`web-asks.test.ts` (extend):** a request with an `ask` view → the row's
   `view` matches; still pending after the row is drawn; abort → `DISMISSED` and
   no row. Re-assert the existing «never settles without abort» test. Mutation:
   make the requester resolve `{allowed:true}` → red (already pinned, kept).
3. **Render (`Rows.tsx`, react-dom/server or the repo's existing
   render-test pattern in `modern-shell-render.test.ts`):** the row HTML contains
   the labels, the `RISK` word and the risk sentence, contains **no `<button>`,
   no `role="button"`, no `onClick`**, and contains the final «Waiting for
   approval on your phone» line.
4. **`phone-modules.test.ts`:** `ask-options.ts` loads in the web bundle graph
   (`typeof askLayout === "function"`) — the check of the Preconditions.
5. **Journey `packages/daemon/test/generic-ask-web-journey.test.ts`** — AGENTS §8.
   *Core user journey:* the agent asks to share a **risky** container by link
   (a danger option, `human`); **web** (read + chat grant) shows the options and
   the daemon's risk sentence and cannot answer; **phone** answers by option id;
   the tool receives `{allowed:true, scope:"once"}`; the browser's row closes on
   `permission_resolved`. Rig: the real daemon of
   `generic-ask-phone-journey.test.ts` (same `Agent`/`SessionHost`/`Connection`
   helpers, `PROJECT/SESSION`), plus a `web` principal dialled as in
   `web-autoaccept.test.ts:174` (`{kind:"web", scope:"chat"}`) whose
   `RemoteClient` broker's requester is the REAL `createWebAsks(...).requester`,
   and a phone whose broker answers the option id. Assertions, in order:
   a. the web row's `view.danger[0].risk` equals the daemon's sentence and
      `choices` has no danger label; the phone saw the same options;
   b. auto-accept ON on the phone's side does not answer (danger/`human`);
   c. the web requester stays unsettled and the daemon logs no
      `session/resolve_permission` from the web connection (a direct call from
      the web principal gets the allowlist refusal);
   d. the phone answers `link-risky` → the tool gets `{allowed:true, scope:"once"}`;
   e. the web row is removed and its requester settles `DISMISSED`.
   *Red* on the pre-feature code at (a): `row.view` is undefined. *Non-vacuity
   by mutation* (§9): (i) make the web requester resolve allowed on the first
   danger option → (c) must fail; (ii) draw the danger label into `choices` →
   (a) must fail; (iii) mark the option `quick` in the fixture → the phone's
   quick surface must refuse it (the parent's journey), kept green. It stays
   in the gate across later slices.

Run only the narrow files while iterating
(`bun test apps/web/test/ask-view.test.ts apps/web/test/web-asks.test.ts`,
then the journey); before done `bun run check`, lint baseline clean
(AGENTS §4/§6).

## Execution

*— claude-sonnet-5-5, 2026-12-18*

**Repro (on the base commit, before any edit)** — `.tentacle/tmp/generic-ask-web/repro.ts`, an allow + deny + danger `AskView` passed as `options.ask`:
`{"id":"r1","kind":"permission","words":"Share · {}","asker":null,"origin":"main"}` — no field for the options or the risk (feature missing).

**Load-bearing check:** the router emits `ask: askViewOf(...)` (`permission-router.ts:554`); the journey proves the page's real broker/requester receives it (`row.view.danger` carries the daemon's sentence). Held; no stop.

**As built (plan order, no design drift):**
1. `apps/web/src/ask-view.ts` (new, pure): `webAskView` over the phone's `askLayout(ask, {leaseField:false})`.
2. `web-asks.ts`: `AskRow.view`; requester sets `view: webAskView(options?.ask)`; promise/abort path unchanged.
3. `strings.ts` (4 strings), `Rows.tsx` (`AskOptions`: plain `<ul>`/`<span>`, no control), `styles.css` (`.ask-choices`, `.ask-risk`).
4. Fixtures that build an `AskRow` got `view: null` (`sidebar-view`, `strings`, `modern-shell-render` tests).
5. Tests: `ask-view.test.ts` (5), `ask-render.test.ts` (3, new), `web-asks.test.ts` (+2), `phone-modules.test.ts` (+`askLayout`), journey `packages/daemon/test/generic-ask-web-journey.test.ts` (phone via the real permission sheet, browser via the real `createWebAsks`, a raw web-principal `session/resolve_permission` is refused, phone confirms the danger step → `{allowed:true,scope:"once"}`, row closes, requester settles `DISMISSED`).
6. `changelog.d/generic-ask-web.changed.md`. No protocol change, no `protocol.d/` note.

**Environment note (not in the diff):** this worktree has no `apps/mobile/node_modules` (and no `@noble/hashes`/`highlight.js`/`marked` there), so phone-importing tests fail to resolve `@tentacle/client` here — the existing phone journey too. I added an untracked symlink `apps/mobile/node_modules/@tentacle → ../../web/node_modules/@tentacle` (gitignored) to run the journeys. `phone-modules.test.ts` and the whole `apps/web/test` dir still hit the missing `highlight.js`/`@noble` in this worktree (pre-existing; on main's install they resolve), so the `askLayout` line in `phone-modules` is unverified here; `askLayout` itself loads (ask-view/ask-render import it and pass).

**Evidence:** narrow run — `ask-view`, `web-asks`, `ask-render`, `sidebar-view`, `modern-shell-render`, `strings`, journey: 35 pass, 0 fail (phone-modules excluded, env). Biome clean on `apps/web` and the journey file; `tsc -p apps/web` shows only pre-existing missing-module errors from `apps/mobile`, none in the touched files.

**Mutations (each reverted):**
- (ii) danger label pushed into `choices` → `ask-view` danger test, `web-asks` view test and the journey RED (3 fail).
- (i) requester resolves `{allowed:true}` when it has a view → `web-asks` view test and the journey RED (2 fail). (The daemon allowlist is a second wall: the raw web call is refused in the journey.)
- `view: null` (= pre-feature) → `web-asks` view test, render test, and the journey RED on the `row.view` property (3 fail).
- option drawn as `<button>` → `ask-render` test RED («Expected to not contain: "<button"»).
- (iii) «quick» on the danger option stays pinned by the phone journey (unchanged, green).

**Slices:** all DONE except: live use on a real browser not reachable by the agent → task stays in `execution`; the orchestrator asks the owner.

Live use (user-facing): to be recorded — one real risky-ask on a real browser
paired to the owner's computer, phone answering; if not reachable by the agent,
the task stays in `execution` and the orchestrator asks the owner.

## Review

*— (empty until reviewed)*

Reviewer's checklist beyond the diff: the journey test exists, runs across S1–S6
and S7, and is non-vacuous by the three mutations above; the web has no answering
path and no interactive element for an option; the risk sentence is drawn
verbatim and never replaced by a web-side text (Q1); the single broker is still
the only asker; `bun run check` green against the clean lint baseline.

### Round 1 — Verdict: APPROVE

1. No HIGH/MEDIUM findings. Diff is additive: `view` on the row, plain-text rendering (no button/handler), danger drawn only under RISK, requester still settles only on abort.
2. Gate subset: apps/web tests + journey = 271 pass / 0 fail; `bun run lint` clean; `bun run typecheck` clean (all projects incl. apps/web).
3. `ask-options.ts` imports only pure modules (ansi, display-text, core type, protocol): no React Native in the web graph.
4. Privacy grep of the diff: no IPs, user names or key paths.
5. Not done: mutation runs (a sed attempt did not apply; the tree is unchanged) and the full `bun run check`. The mobile e2e gate was not run (no mobile change).

*— claude-opus-5-5, 2026-12-18*
