# feat/generic-ask-tui — The TUI draws every ask by its fields; the danger step; one English wording (slice S4 of generic-ask)

> **Status:** implementation (APPROVED — orchestrator, owner-delegated details 2026-12-17)
> **Branch:** `feat/generic-ask-tui`
> **Type:** feat · **Size:** M · **Blast:** cross-module · **Suited:** Opus plans, Sonnet executes; standard Review
> **Changelog:** `changelog.d/generic-ask-tui.changed.md`
> **Parent (shared design, not re-decided here):** `docs/feat/generic-ask.md`: D3 (clients draw by fields, TUI keys), D7 (danger step, owner Q1 = variant A), D4 and D8 (what a client must refuse to draw, label hygiene), owner Q1–Q5. As built before this slice: `docs/feat/generic-ask-wire.md` (S1), `docs/feat/generic-ask-quick.md` (S2), `docs/feat/generic-ask-phone.md` (S3; its `AskView` seam is reused here).

## Context

*— claude-opus-5-5, 2026-12-17*

S1 put the generic option shape on the wire. S2 moved every automatic answer to
`quick`. S3 made the phone draw the daemon's options as they come. The TUI still
builds its menu from its own per-kind table (`buildPermissionChoices`,
`packages/tui/src/permission-ui.ts:347-535`):

- It never draws an option the daemon declares. The parent's D9 danger option,
  or any future one, is invisible in the terminal. The TUI offers its own rows
  instead, and the router drops their answers as `unoffered`.
- It uses its own words. Owner Q2 asks for one English wording everywhere, the
  daemon's: «Allow once / Deny», not «Yes / No», «Publish once», «Show once».
- Its quick keys are fixed answers, not flags. `y` always sends
  `{allowed:true, scope:"once"}` (`permission-reply.ts:206-208`), and `a` means
  "the second row" (`:209-215`).
- Two laptop-built asks (hooks trust, session hop) get their rows only from this
  TUI table (`permission-ui.ts:303-337`). Parent S4 moves them to the generic
  shape, built on the laptop.

S4 makes the TUI draw by fields (parent D3) and adds the danger step (parent D7,
variant A). The TUI never writes a risk text: `danger.risk` is the daemon's
sentence, built from the facts it inspected (owner Q1). Its only fixed words are
the three always-true lines of D7.

Not in this slice:
- the router's temporary derivation and the client-side kind flags (S5);
- folding `question_request` in (S6, owner Q3);
- the first real danger ask, `fix/container-share-privileged` (owner Q4:
  everything confirmable, no public option);
- the lock screen (S2 already honours owner Q5);
- the phone (S3, merged).

**Repro (2026-12-17, this branch = `main` at `785b75771`).** Each request is fed
to the daemon's projection and to the TUI's table.
`.tentacle/tmp/generic-ask-tui/today.ts`:

```ts
import type { PermissionRequest } from "@tentacle/core";
import { standardOptions, wireOption } from "@tentacle/core";
import { buildPermissionChoices } from "../../worktrees/generic-ask-tui/packages/tui/src/permission-ui.ts";

const risky: PermissionRequest = {
  kind: "container_share", tool: "container_share", level: "ask",
  title: "Share port 80?", input: {}, reply: { maxChars: 2000 },
  options: [
    { id: "deny", role: "deny", label: "Don't share", quick: true, response: { allowed: false } },
    { id: "talk", role: "reply", label: "No, let's talk about it", response: { allowed: false } },
    { id: "link-risky", role: "allow", label: "Share anyway with a secret link…",
      danger: { risk: "This container is privileged" }, response: { allowed: true, scope: "once" } },
  ],
};
const show = (name: string, req: PermissionRequest) => {
  const daemon = (req.options ?? standardOptions(req, req.reply !== undefined)).map(wireOption);
  console.log(name);
  console.log("  daemon:", daemon.map((o) => `${o.optionId}=${o.name}${o.danger ? "[danger]" : ""}`).join(" | "));
  console.log("  tui   :", buildPermissionChoices(req)
    .map((c) => `${c.label}${c.response.optionId ? `#${c.response.optionId}` : ""}`).join(" | "));
};
show("risky container_share (D9)", risky);
show("tool shell", { tool: "shell", level: "ask", title: "Run npm run build?", input: {},
  reply: { maxChars: 2000 }, suggestion: { prefix: "npm run" } });
show("app_publish", { kind: "app_publish", tool: "app_publish", level: "ask", title: "Publish?",
  input: {}, appSync: true });
show("workload_shell no prefix", { tool: "workload_shell", level: "ask", title: "Run?", input: {} });
```

```
risky container_share (D9)
  daemon: deny=Don't share | talk=No, let's talk about it | link-risky=Share anyway with a secret link…[danger]
  tui   : Share with a secret link | Share PUBLICLY: anyone with the address | No | No, let's talk about it
tool shell
  daemon: allow_once=Allow once | allow_always=Allow `npm run` commands for this session | reject_once=Deny | reply=No, let's talk about it
  tui   : Yes | Yes, and don't ask again for `npm run` commands | No | No, let's talk about it
app_publish
  daemon: allow_once=Allow once | app_sync=Allow & keep updated | reject_once=Deny
  tui   : Publish once | Allow & keep updated | No
workload_shell no prefix
  daemon: allow_once=Allow once | allow_always=Allow for the rest of this session | reject_once=Deny
  tui   : Yes | No
```

What it shows:
- The declared set is ignored. The TUI offers two shares the daemon never
  offered, and never draws the danger option.
- No TUI row carries an `optionId`. Every answer goes through the router's
  temporary derivation (`permission-router.ts:241-254`).
- The words differ on every set.
- The last block is the one place where the TUI's words are RIGHT and the
  daemon's are wrong. A workload approval is scoped to that workload
  (`packages/agent/src/permission-gate.ts:67-94`), and without a prefix the TUI
  deliberately offers no lasting option (`permission-ui.ts:500-522`). The parent
  inventory flagged the daemon's wording (`generic-ask.md:147`). OD8 moves the
  TUI's words into core.

(Run from the worktree with `bun <path>`.)

## Implementation

*— claude-opus-5-5, 2026-12-17*

### Load-bearing assumption

**Every daemon ask reaches the TUI's requester with the router's view of the
wire options, and an explicit `optionId` is sent as is. A laptop-built ask
arrives without that view and is answered straight to its laptop caller.** Both
halves are verified:

- The TUI and the router share ONE broker (AGENTS §7). `remote-client.ts`
  passes `ask: action.ask` into that broker call
  (`packages/client/src/remote-client.ts:6177-6188`). The view is
  `askViewOf(update)` (`permission-router.ts:184-211`): the drawable options in
  the daemon's order, the `undrawn` count and the reply words. The requester
  gets it as `PermissionRequestOptions.ask` (`packages/core/src/permission.ts:373-386`).
  The TUI's requester ignores it today (`permission-ui.ts:791-842`).
- `optionFor` returns the offered, drawable option named by
  `response.optionId` (`permission-router.ts:238-239`). That is the only path
  to a danger option: the derivation filters danger out (`:241`).
- Laptop-built asks call the broker directly, with no router and no view:
  - hooks trust (`packages/cli/src/hooks-trust.ts:188-197`). Its caller reads
    `allowed` and `scope` (`trustOutcome`, `:52-66`: `scope:"session"` →
    stored «trusted» / «never»);
  - the session hop (`packages/cli/src/hop-turn.ts` `hopPromptRequest`, raised
    via `hop-feed.ts:146`);
  - the hop's mount ask (`packages/cli/src/hop-targets.ts:499,865`);
  - a pod's app publish through the laptop (`packages/cli/src/local-runtime.ts:1444`;
    `pod-apps.ts:41` strips `appSync`).
  So a local ask must be answered with its declared choice's own `response`.
  Answering by role alone would lose «Always trust this project»'s
  `scope:"session"`.

### Preconditions

- **Wire + core (S1, S3):**
  - `AskChoice`, `standardOptions(req, replyable)`, `REPLY_COPY`,
    `wireOption`, `askOptions` (`packages/core/src/ask-choices.ts:51-238`);
  - the raise-time rules, which guarantee one deny, danger never
    lasting/quick/primary, at most one quick per role
    (`validateAskChoices`, `:246-291`);
  - `quickOf(options, role)` (`packages/protocol/src/permission.ts`, used by
    the router at `permission-router.ts:254`);
  - `drawable(option)` (`permission-router.ts:174-176`).
- **The router's answer rules:**
  - a reply goes only with `!allowed`, on a reply-role option (`:529-549`);
  - a field `value` is built only with the laptop's `hostDesktop` bit
    (`:556-566`);
  - `human` is set when the update says so or there is no drawable quick allow
    (`:354-356`), so client auto-accept never answers the D9 set;
  - the lease field bit `desktopLeaseMinutes` exists only with `hostDesktop`
    (`:326-334`);
  - a question is answered by `allowed` or `optionId: "answer"` plus words
    (`:514-525`; `remote-client.ts:6157-6160`);
  - a `dismissed` answer sends nothing, clears the prompt and shows the next
    one (`:427-434`, `:507-508`): the parent's «nothing drawable» path.
- **The TUI code to replace:**
  - `buildPermissionChoices` and its 9 per-kind branches, `hooksTrustChoices`,
    `hopChoices` (`permission-ui.ts:303-535`);
  - the fixed keys `y` / `a` / `n` / Esc (`permission-reply.ts:200-221`);
  - the minutes answer by `choice:"lease"` with no id (`:272-285`);
  - the field's submit by `allowed` (`:311-320`);
  - auto-accept's id-less answer (`permission-ui.ts:748-756`, `:803-809`).
- **Row arithmetic:** the layout counts rows from `permission.choices.length`
  (`app-layout.ts:510-522` → `permissionPromptRows`,
  `components/PermissionPrompt.tsx:23-34`). The component draws labels from
  `AppView.tsx:146,152`.
- **Arming:** `ARM_MS` = 500 and `isArmed` (`permission-reply.ts:86-96`).
  Refusals pass while disarmed (`:174-180`).
- **Label hygiene source:** `oneLine` (`packages/tui/src/commands.ts:58`; it
  drops bidi and zero-width characters, `mcp-panel.ts:9`) and `truncateCells`
  (`cells.ts`).
- **Glyphs:** one source with an ASCII fallback on legacy Windows consoles
  (`packages/tui/src/glyphs.ts:1-30`, pinned by `test/glyphs.test.tsx`).
- **Single broker:** unchanged. The TUI stays the ONE broker's requester. An
  answer still flows broker → router → `session/resolve_permission`.
- **Logic in pure modules** (AGENTS §7): the new layout and key decisions go in
  pure modules. `PermissionPrompt.tsx` only renders.
- **The phone's reference implementation** (S3): `apps/mobile/src/ask-options.ts`
  (`askLayout`, `DANGER_LINES`) and `permission-sheet.ts:360-408` (by-role
  responses, the local view). The TUI cannot import `apps/mobile` (OD1).

### Design

All of it is the parent's D3 + D7 (and D4/D8 for what must not be drawn). Below
is how it lands in a terminal.

**1. The menu's source (`permission-ui.ts` requester).**
- With `options.ask` (every daemon ask): draw `ask.options`. A row's answer is
  built BY ROLE, with its id, as on the phone:
  - allow → `{allowed:true, scope:"once", optionId}`;
  - deny → `{allowed:false, optionId}`;
  - reply → opens the field (below).
  The daemon maps the id back (S1).
- Without it (a laptop-built ask): draw
  `(req.options ?? standardOptions(req, req.reply !== undefined)).map(wireOption)`.
  Each row's answer is `{...choice.response, optionId: choice.id}` (OD2).
- The requester keeps the view beside `pending` (state + ref), and drops it with
  `pending` on answer, withdrawal and the next ask.

**2. The pure view-model (new `packages/tui/src/ask-menu.ts`).**
`askMenu(source, ctx: { leaseMinutes, leaseField, browserSwitch, browserEligible })`
returns:

```ts
interface AskMenu {
  rows: MenuRow[];        // what the dialog draws, in order (the layout counts rows.length)
  choices: PermissionChoice[];  // the selectable rows, in order (arrows move over these)
  preselect: number;      // index into choices
  keys: { y?: number; a?: number; n?: number; t?: number };  // indexes into choices
  answersByText: boolean; // no allow at all, a reply exists: `y` opens the field (a question)
  nothingDrawable: boolean;
}
type MenuRow =
  | { kind: "choice"; index: number }
  | { kind: "separator" }
  | { kind: "note"; text: string };
```

- **`choices`, in order:**
  1. The safe options (no `danger`) in the daemon's order. For every standard
     set that is today's order: allow, lasting / other allows, deny, reply.
  2. The client's browser row («Allow once, and act without asking in this
     session's browser», `browserAuto`), inserted before the reply option (else
     last). It appears only where it does today: a browser ask, not hard, on a
     surface with `browserSwitch` (`permission-ui.ts:486`). It answers with the
     quick allow's id.
  3. Then the danger options, each `{ danger: { risk, word } }`.
- **`rows`:** each choice, plus:
  - a `separator` before the first danger choice;
  - a `note` «1 more option needs a newer tentacle» («N more options…») when
    `undrawn > 0`;
  - a `note` «Answer this on another device» alone when nothing is drawable.
- **`preselect`** (OD3), the first that exists:
  1. the quick allow;
  2. the first safe non-lasting allow without a field;
  3. the reply option (a question);
  4. the quick deny.
  Never a danger row.
- **`keys`** (parent D3):
  - `y` = the quick allow;
  - `a` = the first safe lasting allow (OD4);
  - `n` / Esc = the quick deny, else the first deny;
  - `t` = the reply option.
  No key index ever points at a danger choice.
- **The client re-checks the flags it draws by:**
  - an option with `danger` is drawn ONLY as danger, whatever else it carries
    (a danger + quick, danger + lasting or danger + field set);
  - `quick` counts only through `quickOf` (two quick allows → none).
- **Labels (D8.3):** `oneLine`, then 80 cells with «…». A duplicate label gets
  « (2)», « (3)». The risk sentence: `oneLine`, 300 characters.
- **The minutes field** stays as it is (OD6). A row carries `minutesField` only
  when its option has a `field` AND the request has `desktopLeaseMinutes` (the
  laptop's `hostDesktop` bit, never the wire alone). Its label is the laptop's
  `Allow ${minutes} ${field.unit}`, with the live minutes, as today.
- **`dangerWord(confirm?)`** (OD5): the word to type in step 2.
- **`dangerStepView(choice, typed, columns)`:** the rows of step 2, for the
  component and the layout:
  - `⚠ RISK  <label>`;
  - the risk sentence, wrapped;
  - the three fixed lines (`DANGER_LINES_TUI`): «Asked every time, never
    remembered» · «Never auto-accepted, never from the lock screen» · «Esc to
    cancel» (OD7);
  - `Type <word> and press enter to confirm: <typed>▏`;
  - the footer ` type the word · enter confirm · esc back`.

`buildPermissionChoices` and its per-kind branches, `hooksTrustChoices` and
`hopChoices` are deleted. `PermissionController` exposes `menu: AskMenu`
(`choices` stays as `menu.choices` for the existing readers).

**3. Keys (`permission-reply.ts`, pure).**
- `DialogContext` gains `menu` (for `keys` and `answersByText`) and `now`.
- **Menu mode:**
  - `y` answers `choices[keys.y]`. With none: when `answersByText`, it opens
    the field; otherwise nothing.
  - `a` answers `choices[keys.a]`, or nothing.
  - `n` / Esc answer `choices[keys.n]`. When nothing is drawable they resolve
    `DISMISSED` instead (nothing sent, `:507-508`).
  - `t` opens the field when `keys.t` exists.
  - Enter on a normal row answers it (approvals are still gated by `armed`).
  - Enter on a danger row, when armed, switches to danger mode. It never
    answers.
- **The new mode** `{ mode: "danger"; optionId; text; openedAt }`:
  - a printable letter appends (at most 20); Backspace deletes;
  - Esc goes back to the menu, with the danger row still selected;
  - Ctrl+C stops the turn, as today;
  - a paste is ignored (layer-dialog: the word is typed, never pasted);
  - Enter answers `{allowed:true, scope:"once", optionId}` only when ALL hold:
    1. `now − openedAt ≥ ARM_MS` (step 2 re-arms, parent D7);
    2. `text.toLowerCase() === word`;
    3. the option is still in `menu.choices` and still danger.
    Otherwise nothing is sent and the step stays open.
  - `draftOf` the danger mode is "" (no draft to give back).
- **The minutes field's Enter** answers
  `{allowed:true, scope:"once", optionId: <the field row's id>, leaseMinutes}`.
- **The reply field's Enter:**
  - words → `{allowed:false, message, optionId: <the reply option>}`. For a
    question that is `optionId:"answer"`, which the router accepts (`:521`).
  - blank → the `n` answer (the quick deny / the question's skip).
  - On a laptop-built ask: `{...reply.response, message, optionId}`.

**4. Auto-accept.** The rule is unchanged: `autoApproves(req, own)`. The router
already marks `human` when there is no quick allow. An automatic answer now
carries the quick allow's id when the view has one (OD9 of S3, same here). Both
places do this: the requester's first-sight answer (`:803-809`) and `applyAuto`
on a prompt already on screen (`:748-756`). The hop's `auto: true` marker stays.

**5. Laptop-built asks, in the generic shape (cli).** Their words now live in
the laptop's builder, in one place:
- `hooks-trust.ts` declares `options`:
  - `trust_once` «Trust for this session» (allow, quick, `{allowed:true, scope:"once"}`);
  - `trust_always` «Always trust this project» (allow, lasting, `scope:"session"`),
    only with a store;
  - `dont_trust` «Don't trust» (deny, quick);
  - `never_project` «Never for this project» (deny, lasting,
    `{allowed:false, scope:"session"}`), only with a store.
- `hopPromptRequest` and `mountAsk` declare:
  - `move` «Move it» (allow, quick, once);
  - `dont_move` «Don't move» (deny, quick);
  - the reply option «No, let's talk about it», only with `req.reply`.
- Each set passes `validateAskChoices` (a test pins it). These asks never leave
  the laptop, so nothing on the wire changes.

**6. Core words (OD8).** `standardOptions` for `tool === "workload_shell"`:
- the lasting option reads «Allow \`<prefix>\` commands on this workload»;
- it is offered only with a `suggestion`.
This is the TUI's correct wording (`permission-ui.ts:506-522`), moved to the one
place. Every other standard label is already the daemon's.

**7. The component (`PermissionPrompt.tsx`) and layout.**
- The component maps `menu.rows` (or, in danger mode, `dangerStepView`; in
  reply mode, `replyView`) to rows:
  - a separator row `──`;
  - a danger row: `glyphs().danger` («⚠», ASCII «!») + the word `RISK` + the
    label;
  - note rows, dim.
- Selection is drawn as today. No hue carries meaning (owner colour-blind):
  glyph, word, position and the second step do.
- `permissionPromptRows` takes the body row count from the same views, so the
  layout and the paint cannot disagree (`app-layout.ts:510-522`).
- The footer names only the keys this ask has.

#### Orchestrator decisions

The owner delegated the details; each pick is the recommended one. None weakens
an AGENTS §7 trust rule:
- no new pod → laptop effect;
- every automatic rule stays at S2 or stricter;
- a pod-built option still decides nothing on the laptop (D8.1);
- the lease value is still gated by `hostDesktop` in the router.

- **OD1:** the TUI gets its own pure `ask-menu.ts` and does not share the
  phone's `askLayout`.
  - `apps/mobile` is not importable from `packages/` (React 19 vs 18, the
    reason `autoApproves` moved to core, `permission-ui.ts:81-87`).
  - The placement differs anyway: capsules vs a vertical keyed menu.
  - The shared truths (`quickOf`, `drawable`, `AskView`, `standardOptions`)
    are already in protocol/core/client and are reused.
  - A shared core classifier is noted as debt for S5, not added here.
- **OD2:** a laptop-built ask is answered with its declared `response` (plus
  its id), not by role. Its caller reads `scope` (`trustOutcome`). These
  options are the laptop's own, never a daemon's or a pod's, so their
  responses are trusted. The router path is untouched.
- **OD3:** the preselected row is the quick allow, never `primary`.
  - In a terminal, preselection IS the Enter reflex.
  - `desktop-control-d4b` D3 decided that Enter must be the narrow answer
    (`permission-ui.ts:429-433`). S3's `primary` on the lease is the phone's
    accent (S3 OD3).
  - The TUI ignores `primary`. This is stricter than reading it.
- **OD4:** `a` = the first safe lasting allow (parent D3, literally).
  - On a first app publish that is «Allow & keep updated». Today no key picks
    it (`permission-ui.ts:387-389`).
  - It is a lasting choice, and `a` means "and don't ask again".
  - A pod's publish never offers it (`pod-apps.ts:41`).
  - On a share or a desktop ask `a` does nothing (their extra allows are not
    lasting), as today.
- **OD5:** the danger word, for parent D7's «`danger.confirm` reduced to its
  first word, or «confirm»».
  - Take `danger.confirm`, lowercased and split on non-letters. Skip leading
    gesture words (`hold`, `press`, `tap`, `type`, `click`, `to`). Take the
    first remaining word if it has 3–20 ASCII letters; else «confirm».
  - D9's own example, «Hold to share anyway», gives `share`. That is the word
    the parent and the mockup show (`.tentacle/mockups/generic-ask/`, TUI
    frame «Type share and press enter to confirm»). A literal first word would
    give «hold», a phone gesture.
  - The 3-letter floor keeps step 2 a deliberate act even when a daemon writes
    `confirm: "y"`.
- **OD6:** the minutes field, its caption (`permissionCaption`) and the
  kind-keyed display helpers (`permissionView` for `workflow_approve`/shell,
  the browser-hard caption) stay as they are. They are display, or the
  `hostDesktop`-gated field that S5 makes generic. S4 does not re-design them.
- **OD7:** the TUI's third fixed line is «Esc to cancel», not «Release to
  cancel». Owner Q1 keeps only the client's lines constant BECAUSE they are
  always true. A terminal has no hold to release; its gesture is a typed word,
  and Esc backs out. The first two lines are the phone's, word for word.
- **OD8:** `workload_shell`'s wording moves to core (Design 6).
  - Owner Q2 = one wording, the daemon's. Here the daemon's is wrong (parent
    inventory) and the TUI's is right.
  - Dropping the prefix-less lasting option only narrows what any client can
    choose.
  - Daemon/phone tests that pin the old label are updated.
- **OD9:** hop words «Move it» / «Don't move» (no «Yes / No», Q2); hooks-trust
  words unchanged. Both are laptop-written, in one place.
- **OD10:** no `protocol.d/` note. Nothing on the wire changes: the TUI reads
  fields that S1 already sends. The laptop-built `options` never leave the
  process.

### Files

Dependency order:
1. `packages/core/src/ask-choices.ts`: `workload_shell` wording (OD8).
2. `packages/cli/src/hooks-trust.ts`, `packages/cli/src/hop-turn.ts`,
   `packages/cli/src/hop-targets.ts` (`mountAsk`): declared `options` (Design 5).
3. `packages/tui/src/ask-menu.ts` (new, pure): `askMenu`, `dangerWord`,
   `dangerStepView`, `DANGER_LINES_TUI`, label hygiene.
4. `packages/tui/src/glyphs.ts`: `danger` glyph + its ASCII fallback.
5. `packages/tui/src/permission-ui.ts`:
   - the requester keeps `options.ask`;
   - `menu` on the controller;
   - auto answers with the quick id;
   - delete `buildPermissionChoices`'s branches, `hooksTrustChoices`,
     `hopChoices`.
6. `packages/tui/src/permission-reply.ts`: keys by `menu.keys`, the danger
   mode, the reply/minutes answers with ids, footers.
7. `packages/tui/src/keys/snapshot.ts`, `keys/layer-dialog.ts` (pass `menu` and
   `now`; paste ignored in danger mode), `keys/execute.ts` (unchanged
   `browserAuto` effect; verify).
8. `packages/tui/src/components/PermissionPrompt.tsx`, `AppView.tsx`,
   `app-layout.ts`: draw and count the rows from the views.
9. Tests (below). The existing TUI tests that assert the old words or import
   `buildPermissionChoices` move to the daemon's words (Q2) and to explicit
   `optionId`s:
   - `apps-view`, `browser-action-choices`, `desktop-action-choices`,
     `permission-preview`, `permission-question`, `permission-reply`,
     `permission-workload-shell`, `session-hop`, `workflow-approve-choices`;
   - the frame tests: `app-frames`, `app-structural-*`, `apps-panel-app`,
     `keys-layers`, `permission-agent-line`, `permission-cwd-line`,
     `permission-shell-command`, `workflow-approve-app`, `workflow-approve-view`;
   - cli hooks-trust / hop tests;
   - any daemon/phone test pinning the `workload_shell` label.
10. `changelog.d/generic-ask-tui.changed.md`: one bullet, «The terminal shows
    every approval with the same words as the phone and draws risky options
    with a typed confirmation».

### Failure modes

| Case | How it converges |
|---|---|
| A danger option also `quick` / `lasting` / `primary` / `field` (a daemon bug past D2) | Drawn ONLY as a danger row; no key, preselection, auto-accept or minutes field reaches it. |
| `y` / `a` / `n` / Enter-on-another-row / auto-accept aimed at a danger option | Impossible by construction: `keys` and `preselect` never index a danger choice. Only the danger mode's Enter sends it. |
| Stray key: the ask appears under typing; Enter repeated into step 2 | `ARM_MS` on the menu (as today) AND on step 2 (`openedAt`). Step 2 also needs the typed word, and a paste is ignored. |
| Ask withdrawn (answered on the phone, turn cancelled) during step 2 | `onAbort` closes the dialog and resets the mode (`closeDraft` → `MENU`). Nothing is sent (`DISMISSED`). The next ask opens in menu mode, freshly armed. |
| The ask's set changes between step 1 and Enter (a re-delivered ask) | Enter re-reads `menu.choices`: the id must still be there and still danger, else nothing is sent. |
| Wrong or partial word | Nothing is sent; the step stays open; Esc goes back. |
| Unknown role / unknown `requires` (skew after S1) | Not drawn (the router's `drawable`); «N more options need a newer tentacle». The rest are answerable. |
| Nothing drawable | «Answer this on another device». `n` / Esc → `DISMISSED`, nothing sent; the router shows the next ask and the ask stays pending for another client (`:427-434`). |
| Two quick allows (ambiguous) | `quickOf` → none. No `y`; preselect falls to the first safe once allow; auto-accept does not answer (router `human`, `:354-356`). |
| No quick deny | `n` / Esc pick the first deny (D2 guarantees one). |
| Long / bidi / control-laden / duplicate labels or risk (a pod daemon's words, D8) | `oneLine`, bounded (80 cells / 300 chars), duplicates numbered. Words only: role, placement, keys and danger are typed. |
| A pod's ask with a `field` | No minutes field without `desktopLeaseMinutes` (the laptop's `hostDesktop`); the router builds `value` only with `hostDesktop` (`:556-566`). |
| A daemon writes `confirm: "y"` (or no letters) | `dangerWord` → «confirm» (OD5): step 2 is never a one-key act. |
| A laptop-built ask (hooks trust) answered | Its declared `response` reaches `trustOutcome` intact (`scope:"session"` stored). |
| Reply typed, ask settled elsewhere before send | Unchanged: `onAnswerLost` hands the words back. |
| Version skew in general | No wire change in S4. An older peer is already `VersionMismatch` from S1's bump. |

### Tests

Red before green (§9). Each new test is shown failing on `main` on its own
property assertion, not on an import or type error. Where a unit test is written
after its code, its red is shown by the journey's mutations.

**Core journey (AGENTS §8): «a tool asks something risky → the person confirms
it in the terminal by typing the word → the tool runs; the other device's
prompt closes»**, `packages/tui/test/generic-ask-tui-journey.test.tsx`.
- **The rig:**
  - The real `App` over the real RPC stack (`createLocalRuntime` →
    `RemoteClient` ↔ `Connection` → `SessionHost`), copying
    `packages/tui/test/voice-journey.test.tsx:16-20,129-141`.
  - Frames come from `ink-testing-library`.
  - The daemon's agent has S1's `share` tool, raising `RISKY_SHARE`
    (`packages/daemon/test/generic-ask-journey.test.ts:55-77,102-135`).
  - A second client (another device) is a token `RemoteClient` on the same
    session. Its broker's requester records each request's `signal`.
- **Cross-cutting rules crossed:** the single broker; auto-accept (ON, via
  Shift+Tab); the blocking-update class (unchanged); routing by explicit id.
- **Arming:** wait with `ARM_MS + 60` (the arming property itself, as
  `workflow-approve-app.test.tsx:68`). Every other wait is `until` on a frame
  or on the tool's answers, never a fixed sleep.

Steps:
1. The frame shows «Don't share», «No, let's talk about it», a separator and
   «⚠ RISK  Share anyway with a secret link…». It has no «Share with a secret
   link» and no «Share PUBLICLY». **Red on `main`.**
2. Shift+Tab: auto-accept ON (the badge is in the frame). `y` and `a` are
   pressed; the tool has no answer.
3. ↓ to the danger row, Enter (armed). Step 2 shows the risk sentence, the
   three `DANGER_LINES_TUI` and «Type share».
4. Three Enters send nothing; the tool still has no answer:
   - `share` + Enter typed at once (before step 2 armed);
   - after `ARM_MS`, `shar` + Enter;
   - a paste of `e`, then Enter.
5. `e` + Enter → the tool gets `{allowed:true, scope:"once"}`. The other
   device's prompt signal aborts (`permission_resolved`). The TUI's dialog is
   gone.

Second case, in the same file: the TUI is in step 2 and the other device
answers «Don't share» by id. The TUI's dialog closes and the TUI sends nothing.
The tool got exactly one answer, `{allowed:false}`. A second ask then opens in
menu mode.

Non-vacuity by mutation (each applied alone, reverted):
- danger options laid out as normal rows → red at step 1;
- the word check removed → red at step 4;
- the step-2 re-arm removed → red at step 4;
- `onAbort` keeps the mode → red in the second case.

**Unit tests:**
- `packages/tui/test/ask-menu.test.ts` (pure):
  - every standard set: labels are the daemon's words; order; preselect = the
    quick allow (the desktop lease is `primary` and NOT preselected, OD3);
  - the D9 set: rows, separator, danger;
  - keys: `y` → quick allow; `a` → `allow_always` / `app_sync`, none on a share
    or a desktop ask; `n` → quick deny; `t` → reply; no key on danger;
  - the question view: preselect Answer…, `answersByText`;
  - the browser row only on an eligible browser ask with `browserSwitch`;
  - the minutes field only with `field` + `desktopLeaseMinutes`;
  - unknown role / `requires` → the note; nothing drawable;
  - danger + quick / lasting / field → danger only; two quick allows → no `y`;
  - label hygiene: bidi, ESC, the 80-cell bound, duplicates; risk bound;
  - `dangerWord`: «Hold to share anyway» → `share`; absent → `confirm`; `"y"`
    → `confirm`; «Hold» → `confirm`; a 25-letter word → `confirm`;
  - a laptop-built set's rows carry the declared responses.
- `packages/tui/test/permission-reply.test.ts` (extend):
  - danger mode: open only armed; re-arm; wrong word; Backspace; Esc back;
    Ctrl+C;
  - `y` / `n` / Esc carry the option ids;
  - the minutes answer carries the field row's id;
  - the reply submit carries the reply id; blank → the `n` answer; the question
    → `answer`.
- A `usePermissionBroker` test (the existing hook harness):
  - auto-accept sends the quick id and never answers a `human` ask;
  - a withdrawal in danger mode sends nothing and resets the mode.
- cli: the hooks-trust and hop sets pass `validateAskChoices`; `trustOutcome`
  of each declared option (red on `main`: no `options`).
- core: `workload_shell` with and without a prefix (OD8).

**Gate:** narrow runs per step; then `bun run check`: all pass except the
opt-in skips; lint clean.

**Live use** (AGENTS §10): the owner answers one ordinary ask in the real TUI
(«Allow once» / «Deny» words, `y` / `n`). It is recorded in Execution, or the
task stays in `execution`. The first real danger ask comes with
`fix/container-share-privileged`.

**Debt (not in this slice):** one shared core classifier (quick / lasting /
danger / undrawn) for the phone's `askLayout` and the TUI's `askMenu` → a
candidate for S5 (OD1).

## Execution

*— claude-sonnet-5-5, 2026-12-17*

**Load-bearing check** (before any edit): holds. `ask: action.ask` at
`remote-client.ts:6186`, explicit-id rule in `permission-router.ts` `optionFor`;
the Context repro re-run on `867ebdc95` printed the doc's output unchanged.

**As built, in order**
1. OD8, `core/src/ask-choices.ts`. Red first: `workload_shell` without a prefix
   got «Allow for the rest of this session».
2. Declared options: `cli/src/hooks-trust.ts` (`hooksTrustOptions`),
   `cli/src/hop-turn.ts` (`HOP_ASK_OPTIONS`, shared with `hop-targets.ts`
   `mountAsk`). Red first: 3 tests, no `options` on the requests.
3. Journey test, red before any TUI edit (2 fail: the frame showed «Share with a
   secret link | Share PUBLICLY | No | No, let's talk about it», no «Don't
   share», no danger row). Green after step 4: 2 pass.
4. TUI: `ask-menu.ts` (new, pure), `permission-reply.ts`, `permission-ui.ts`,
   `keys/layer-dialog.ts`, `keys/snapshot.ts`, `PermissionPrompt.tsx`,
   `AppView.tsx`, `app-layout.ts`, `glyphs.ts`.
5. Unit tests: `test/ask-menu.test.ts` (written after its code), the danger
   mode in `test/permission-reply.test.ts`; existing tests moved to the daemon's
   words and explicit `optionId`s through `test/support-ask-menu.ts`.

**Mutations** (each alone, then reverted)

| Mutation | Result |
|---|---|
| danger options laid out as normal rows | red, journey step 1: `Expected to contain: "⚠ RISK  Share anyway with a secret link…"` |
| the word check removed | red, journey step 4 (`…journey.test.tsx:252`, before formatting) |
| the step-2 re-arm removed | red, journey step 4a (`…journey.test.tsx:245`, before formatting) |
| `onAbort` without `closeDraft` | red: `usePermissionBroker > a withdrawal in the danger step sends nothing and resets the mode`. The journey's second case stays green on this mutation alone: the next ask's own `setMode(MENU)` masks it. |

**Drift from Implementation**
- `quickOf` is re-exported from core (`ask-choices.ts`): the TUI has no runtime
  dependency on `@tentacle/protocol`.
- `wrapCells` moved from `permission-ui.ts` to `cells.ts` (both views use it).
- `askMenu`'s context is `{ req, leaseMinutes, browserSwitch }`; field and
  browser eligibility are read from `req`. The view is kept as an `AskSource`
  ref beside `pending`.
- The two hop builders declare no reply option: neither sets `req.reply`, and
  Design 5 offers it only with that.
- With no safe deny among the drawn options, `n` / Esc resolve `DISMISSED`, the
  same as the nothing-drawable case. With no safe row at all, nothing is
  preselected (`-1`).
- A question raised on the laptop's own broker with no view gets its Answer… /
  Skip pair in `ask-menu.ts` (over RPC the router builds it).
- The reply field's footer is unchanged («empty = No»).

**User-visible wording to look at in Review:** following Q2, `agent_add` loses
«Yes, for this session» and a pod's unpublish ask loses «Stop once»; both now
read «Allow once» (the daemon's standard words; the title still names the act).

**Checks**
- 42 touched/covering test files (tui, cli, core): 706 pass, 0 fail. Ten more
  cli/tui files that drive hop or publish dialogs: 220 pass, 0 fail.
- `bunx biome check` on the changed files and `packages/tui/{src,test}`: clean.
- No schema change, no `protocol.d/` note. Full suite, typecheck and whole-repo
  lint: not run here (the orchestrator's gate).

**Live use:** not done; the agent cannot reach the owner's terminal. The task
stays in `execution` until the owner answers one ordinary ask in the real TUI.

### Drift: merge of main (typecheck)

`git merge main` was clean, but `tsc` failed on two test files: `voice-layer.test.ts` (landed on main) built a `KeyPermission` with the old `choices: []`, now `menu: menuOf([])`; and `generic-ask-tui-journey.test.tsx` imported zod by a path tsc sees as a second copy, so `Tool<…>` instantiation blew up (TS2589). Fix: a `shareTool(): Tool<Record<string, never>>` helper plus a typed `NO_ARGS` schema bridge. With that, plain `tsc --noEmit` fits the default heap again (~3 GB RSS); the earlier OOM came from the runaway instantiation. `bun run check`: 28353 pass, 24 skip, 0 fail.

*— claude-sonnet-5-5, 2026-12-18*

## Review

*— claude-opus-5-5, 2026-12-17* (fresh context; same model as the planner, different from the executor (DeepSeek))

**Verdict: APPROVE.** No HIGH or MEDIUM finding in `git diff main...HEAD`.

**Gate (run by the reviewer):**
- The 40 touched test files: 643 pass, 0 fail.
- Neighbours of the core `workload_shell` change (core tests, `session-grants`, `workload-shell-teardown`, `permission-router`, daemon `generic-ask-journey`): 2083 pass, 0 fail.
- `bun run lint`: clean (3792 files).
- `bun run typecheck`: NOT VERIFIED. `tsc --noEmit` hit the V8 heap limit at about 4 GB twice (`Abort trap: 6`, OOM, no type error printed). Running it with a larger heap needed an approval this session did not have. Execution did not run it either, so the merge gate's `bun run check` is the first real typecheck.
- Full parallel suite: not run (the orchestrator's merge gate).

**Mutations** (each applied alone, reverted, `git status` clean afterwards):
- Removing the step-2 re-arm (`permission-reply.ts` `stepDanger`): the journey test and the `permission-reply` danger-step test both go red.
- Letting a danger option that is also `quick` count as safe (`ask-menu.ts` `askMenu`): the test «no key and no preselection reaches it» goes red.

**Attacks tried:**
1. Can a pod-supplied `options` array be answered with its declared `response` (a lasting scope smuggled in)? No. Declared responses are used only without a router view, which means only laptop-built asks. `podPublishAsk` and `podUnpublishAsk` (`cli/src/pod-apps.ts`) build their own request with no `options`. So D8.1 and §7 «a pod is not trusted» hold.
2. A question answered over RPC with `{allowed:false, optionId:"answer", message}`: the router accepts it (`client/src/permission-router.ts` `decide`: `optionId === QUESTION_ANSWER_OPTION`).
3. Minutes on a pod ask: the field is offered only with `desktopLeaseMinutes`, and the router still gates `value` on `hostDesktop`.
4. Auto-accept: a laptop-built ask keeps the bare `{allowed:true, scope:"once"}`. A daemon ask sends the quick allow's id. Two quick allows give no `y`, and the router marks the ask `human`.
5. Danger step: a paste is consumed in `layer-dialog`; a chunk like `share\r` fails the letters-only check; Esc goes back to the menu without sending anything.
6. Single broker: unchanged (the requester's signature is untouched; it only reads `options.ask`).
7. Privacy scan of the diff: no IP address, user name, host name or key path.

**Still open:**
- Typecheck (above).
- Live use by the owner (§10): the task stays in `execution` until it is recorded.

**How the executor behaved:** the drift is recorded honestly in Execution. The tests are not vacuous. It did not run typecheck or the full suite, and it said so.
