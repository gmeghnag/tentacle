# eval/generic-ask — One confirmation, drawn as it comes by every client

> **Status:** context + design; ALL owner questions answered (Q1–Q2 15/12, Q3–Q5 17/12): ready to promote (owner approves the slices)
> **Branch:** none (an `eval`; it is promoted to `docs/feat/` when approved, and the code branch opens then)
> **Type:** eval · **Size:** L overall, split into 7 slices + the first consumer (§ Migration) · **Blast:** load-bearing (protocol schema, single broker, auto-accept, lock screen) · **Suited:** a strong model plans and executes; fresh-context Review is mandatory for every slice marked load-bearing
> **Changelog:** none for the eval. Each slice names its own fragment.
> **Mockups:** `.tentacle/mockups/generic-ask/index.inline.html` (open in Chrome; add `?nuovo=1` to show what is new) · `.tentacle/mockups/generic-ask/tutto.static.html` (no script)

## Context

*— claude-opus-5-5, 2026-12-15*

**Owner request (2026-12-15):** «oggi su app mobile abbiamo un'interfaccia comune
a tutte le volte che un'accettazione manuale è richiesta? così cambia solo il
contenuto API senza dover reimplementare nel codice dell'app ogni volta … il
senso è deduplicare e scalare a costo zero». Then «ok procedi» to this plan:

- The confirmation UI becomes generic on every client: phone, TUI and web.
- The daemon sends the options (label, allow/deny role, a danger flag) and the
  detail lines.
- The client draws them as they come and answers with the chosen option id
  only. The daemon maps the id back to its meaning.
- Only the shared safety rules stay in the client:
  - one ask at a time, first in first out;
  - the arm delay against stray taps;
  - the reply field;
  - a withdrawn ask sends nothing;
  - recovery when an answer is lost.

**The question being decided:**
1. What is the wire shape of a generic ask?
2. How do the lock screen, auto-accept, the single broker and the "a pod is not
   trusted" rule hold under it?
3. In which slices does it land?
4. Can the first consumer (audit #15: sharing a privileged container's port by
   link) ship with zero client code?

**Evidence: today one ask is described three times, and the copies have drifted.**

Today the meaning of an option comes from three places:
- the daemon's table: `packages/daemon/src/permission-map.ts:31-101` (options)
  and `:231-265` (id → meaning);
- a reconstruction of the kind from the TOOL NAME on the client:
  `packages/client/src/permission-router.ts:171-245`, plus `:391-479`, which
  maps a `PermissionResponse` back to an id per tool;
- a label table in each UI:
  - phone: `apps/mobile/src/permission-sheet.ts:340-436` `sheetOptions`, and
    `:482-510` `responseFor`;
  - TUI: `packages/tui/src/permission-ui.ts:347-532` `buildPermissionChoices`.

So a new ask kind means editing four packages, plus an App Store build, before
anyone sees the right buttons. Repro (2026-12-15) in
`.tentacle/tmp/generic-ask/phone-drops.ts`. It feeds the same requests to the
daemon's `permissionOptions`, the phone's `sheetOptions` and the phone's
`askCard` view-model (what `PermissionSheet.tsx:145-149` really draws):

```
tool
  daemon : allow_once="Allow once" | allow_always="Allow `npm run` commands for this session" | reject_once="Deny"
  sheet  : allow_once="Allow once" | allow_always="Allow `npm run` commands for this session" | reject_once="Deny" | reply="No, let's talk about it"
  drawn  : reject_once="Deny" | allow_once="Allow once" | …allow_always="Allow `npm run` commands for this session" | …reply="No, let's talk about it"

container_share
  daemon : share_link="Share with a secret link" | share_public="Share PUBLICLY: anyone with the address" | reject_once="Deny"
  sheet  : allow_once="Share with a secret link" | share_public="Share PUBLICLY: anyone with the address" | reject_once="No" | reply="No, let's talk about it"
  drawn  : reject_once="No" | allow_once="Share with a secret link" | …reply="No, let's talk about it"

app_publish
  daemon : allow_once="Allow once" | app_sync="Allow & keep updated" | reject_once="Deny"
  sheet  : allow_once="Publish once" | app_sync="Allow & keep updated" | reject_once="No" | reply="No, let's talk about it"
  drawn  : reject_once="No" | allow_once="Publish once" | …reply="No, let's talk about it"

desktop_action
  daemon : allow_once="Allow once" | desktop_lease="Allow 10 min" | reject_once="Deny"
  sheet  : allow_once="Allow once" | desktop_lease="Allow 10 min" | reject_once="Deny" | reply="No, let's talk about it"
  drawn  : reject_once="Deny" | allow_once="Allow once" | desktop_lease="Allow 10 min" | …reply="No, let's talk about it"
```

Three findings from it:
1. **The phone never draws «Share PUBLICLY» or «Allow & keep updated».**
   `AskAction.optionId` only allows `reject_once | allow_once | desktop_lease |
   reply` (`apps/mobile/src/ask-card.ts:128`), and the menu only adds
   `allow_always`/`reply` (`:214-219`). Both options are offered and are in
   `sheetOptions`, but no button reaches them. This is the drift that
   duplication produces.
2. **Three vocabularies for one answer.**
   - The daemon calls the share link `share_link`. The phone calls it
     `allow_once`, and the router translates it back by tool name
     (`permission-router.ts:417-420`).
   - The labels differ on every surface: «Deny» (daemon), «No» (phone), «No»
     (TUI); «Allow once» (daemon) vs «Publish once» (phone, TUI) vs «Yes» (TUI
     shell).
3. **The lock screen depends on the ORDER of the options.**
   - `share_link`, `share_public`, `desktop_lease` and `app_sync` all carry
     `kind: "allow_once"` (`permission-map.ts:39-84`).
   - Every quick-answer surface picks "the first `allow_once`-kind option":
     - `apps/mobile/src/la-render.ts:124-140`
     - `apps/mobile/src/live-activity-action.ts:95-105`
     - `apps/mobile/src/push-render.ts:117-130`
     - `packages/daemon/src/external/asks.ts:108-116`
   - So only the daemon's order keeps the lock screen from sharing PUBLICLY or
     lending a lease. The comments say so (`permission-map.ts:52-54`, `:79`).
     It is correct today, but held up by convention only.

**Evidence: a version-skew hole that the generic shape closes.**

- Client-side auto-accept decides on the kind that the client RECONSTRUCTS from
  the tool name (`permission-router.ts:189-216` → `autoApproves`,
  `packages/core/src/permission.ts:540-562`). It runs in three places: the TUI
  `permission-ui.ts:803`, the phone `permission-sheet.ts:744` and the relay
  `packages/cli/src/relay-policy.ts:65`.
- A future never-auto kind whose tool this client does not know is rebuilt
  without a `kind`, so auto-accept answers it. Repro (2026-12-15), in
  `.tentacle/tmp/generic-ask/skew-autoaccept.ts`:

```
known container_share → kind container_share autoApproves false
unknown future kind   → kind undefined autoApproves true
```

- Today only the `PROTOCOL_VERSION` bump that ships with each new kind covers
  this. A typed `human` flag on the wire covers it with no bump (§ Design D5).

## Inventory

*— claude-opus-5-5, 2026-12-15*

### A. The agent's asks (`permission_request` / `question_request`): 11 kinds, 3 label tables, 7 option pickers

`PermissionRequest.kind` (`packages/core/src/permission.ts:84-95`) is one of:
`tool`, `hooks_trust`, `session_hop`, `workflow_approve`, `browser_action`,
`question`, `agent_add`, `app_publish`, `container_preview`, `container_share`,
`desktop_action`. `workload_shell` is a tool with its own wording.

| Kind | Daemon options (`permission-map.ts`) | Client kind rebuilt (`permission-router.ts`) | Phone labels (`permission-sheet.ts`) | TUI labels (`permission-ui.ts`) | Duplication / drift |
|---|---|---|---|---|---|
| tool (default) | `:96-100` once/always/deny | — | `:420-435` | `:521-532` «Yes / Yes, and don't ask again… / No» | 3 tables; TUI says Yes/No |
| workflow_approve, browser_action | `:90-95` once/deny (`onceOnlyAsk`) | `:189,192` by tool | `:427-435` | `:476-498` (+ browser switch row) | the once-only rule is in core, but each UI re-applies it |
| agent_add | `:90-95` | `:200` | `:353-361` «Yes, for this session / No» | `:370-376` same words | daemon says «Allow once» |
| app_publish | `:80-86` (+`app_sync`) | `:202-208` (`appSync` from an option id) | `:363-374` «Publish once» | `:380-401` «Publish once» / «Stop once» (from `input.op`) | phone never draws `app_sync` |
| container_preview | `:90-95` | `:210` | `:376-384` «Show once» | `:404-411` | 3 tables |
| container_share | `:37-47` `share_link`/`share_public` | `:212`; id rewritten `:417-420` | `:386-396` (`allow_once`!) | `:415-427` | phone never draws `share_public`; 2 id vocabularies |
| desktop_action | `:55-77` (+`desktop_lease`, session name) | `:216-236` (3 flags from option ids and NAMES) | `:401-418` | `:429-471` (+ minutes field, caption `:281-300`) | the label decides a flag (`DESKTOP_SESSION_ALLOW_NAME`) |
| question | `toQuestionRequestUpdate` `:181-206` (own update + own method `session/answer_question`) | `:172-185` | `:345-351` «Answer… / Skip» | `:360-366` | a second wire type for the same UI |
| hooks_trust | laptop-local broker (`cli/src/hooks-trust.ts:190`; phone `apps/mobile/src/hooks-trust.ts`) | — | default table | `:303-317` (4 choices, store-backed) | built on the laptop: correct per §7 |
| session_hop | laptop-local (`cli/src/hop-turn.ts:65-74`) | — | — | `:320-337` | built on the laptop: correct per §7 |
| workload_shell | default | — | default table | `:500-520` (workload-scoped wording) | phone says «for this session», which is wrong for a workload |

**Option pickers that read `kind: allow_once|reject_once` and depend on option order:**
1. `daemon/src/live-activity-notifier.ts:694-698`
2. `daemon/src/push-notifier.ts:305-341`
3. `mobile/src/la-render.ts:124-140`
4. `mobile/src/live-activity-action.ts:95-105`
5. `mobile/src/push-render.ts:117-130`
6. `mobile/src/notification-action.ts:335-341`. Its Approve sends
   `{allowed:true, scope:"once"}`; the router then picks the id per tool.
7. `daemon/src/external/asks.ts:108-116`, the A2A/MCP caller.

The daemon's auto-answer picks the literal id `allow_once`
(`daemon/src/hosted-session.ts:2282, 2333`).

**The web client (`apps/web`) never answers.** It shows «Waiting for approval on
your phone» (`apps/web/src/web-asks.ts:1-10,50-81`, `strings.ts:27-28`), and
`session/resolve_permission` is not in the web allowlist
(`daemon/src/web-allowlist.ts:34-55`).

### B. Human confirmations that are NOT agent asks: about 30 surfaces

Which ones join the generic model, and why:

| Surface | Where | Transport | Generic ask? | Why |
|---|---|---|---|---|
| Hooks trust | `cli/src/hooks-trust.ts:190`, TUI `permission-ui.ts:303-317`, phone `hooks-trust.ts` | laptop broker / `hooks/trust` RPC | **YES (shape only)** | It already goes through the broker. The laptop builds the options in the generic shape, so the same renderer draws it. Never auto-accepted (`human`). It stays laptop-built (§7). |
| Session hop | `cli/src/hop-turn.ts:65-74`, TUI `:320-337` | laptop broker | **YES (shape only)** | Same as hooks trust. `hopAuto` stays a laptop-internal flag, never on the wire. |
| Remote agent question | `question_request` + `session/answer_question` | own update + own method | **YES, folded in** (Q3) | Same UI: a reply option plus Skip. |
| Desktop lease «Allow N min» | an option of `desktop_action`; Stop / +10 min have own methods (`methods.ts:453-454`) | `permission_request` | **YES** (the minutes field becomes a generic `field`) | Stop / +10 are controls, not asks: they stay out. |
| Device pairing [y/N] | `cli/src/pair-layout.ts:106-133`, `pair.ts:827-908`, TUI `pair-view.ts:37-41,101-132`, phone `PairScreen.tsx:358,377` | local stdin / file | **NO** | It bootstraps trust before any session exists, with a SAS compare. A daemon must never be able to raise it. |
| Web grant | `mobile/src/web-grant-sheet.ts:172-275`, `device/web_grant` | own RPC | **NO** | Here the PHONE is the authority admitting a browser, with a scope/duration form. It is not a daemon asking. If a daemon could raise it, a daemon could request its own admission. |
| /quit and Ctrl+C | `tui/src/commands.ts:387-454`, `QuitConfirm.tsx` | local | **NO** | The person's own command; local UI. |
| TUI local y/N: open an artifact, a 3D scene, `/workflow delete … confirm` | `artifact-open.ts:151-163`, `scene3d-row.ts:247`, `workflow-view.ts:691-695` | local | **NO** | The person's own actions. Local; no daemon involved. |
| CLI [y/N] admin prompts (×7) | `config-run.ts:708,1154`, `daemon-stop.ts:230`, `devices-cmd.ts:630`, `kept.ts:520,530`, `setup-status-view.ts:281`, `workspace-mount.ts:1073` | stdin | **NO** | Shell UX before or outside a session. |
| Phone `Alert.alert` (×9) and ActionSheets (delete/archive session, remove computer), outbox decision sheet | `App.tsx:2870,2904,3064`, `SessionScreen.tsx:527,1123,1507,2052`, `HtmlViewer.tsx:46,53`, `drawer-row-menu.ts:56-176`, `ComputersScreen.tsx:311` | local | **NO** | The person's own actions in the app. |
| Voice / camera OS permissions | `voice-permission.ts:61-86`, `camera-access.ts` | OS | **NO** | The operating system's prompt. |
| Park banner | `mobile/src/ask-park.ts` | local | n/a | Presentation of an ask, not an answer. It keeps working on top of the generic ask. |

**The dividing rule:** the generic ask is *"the agent, or the laptop on the
agent's behalf, asks the person"*.
- It travels through the single broker, can be withdrawn and is first-wins.
- Anything the person starts locally, or anything that bootstraps trust
  (pairing, web grants), stays a local UI. Making it raisable by a daemon would
  hand an untrusted daemon a new lever.

## Design

*— claude-opus-5-5, 2026-12-15*

### D1. Wire shape: same names, new option shape

Keep `permission_request` / `permission_resolved` /
`session/resolve_permission`. Every client and every quick-answer surface
already routes them, so renaming would add churn and buy nothing.

The breaking change is the option shape: `kind` is removed and `role` is
required. In `@tentacle/protocol` (`permission.ts`):

```ts
export const AskOptionSchema = z.object({
  optionId: z.string().min(1),        // opaque to every client; the daemon maps it back
  name: z.string(),                   // the label, written by the daemon; the client bounds it and strips control/bidi characters
  role: z.string(),                   // "allow" | "deny" | "reply". NOT an enum: an unknown role must never make this
                                      // blocking update unparseable; the client does not draw that option
  lasting: z.boolean().optional(),    // remembered beyond this ask (a session rule, «keep updated»)
  quick: z.boolean().optional(),      // THE narrow answer: lock screen, notification, A2A caller, auto-accept
  primary: z.boolean().optional(),    // the accent / preselected one (ignored on deny, lasting, danger)
  danger: z.object({ risk: z.string(), confirm: z.string().optional() }).optional(),
  field: z.object({ kind: z.string(), min: z.number(), max: z.number(),
                    default: z.number(), unit: z.string() }).optional(),  // e.g. the lease minutes
  requires: z.array(z.string()).optional(),  // must-understand features (D4)
});
// PermissionRequestUpdateSchema gains:
//   kind?: string     // icon, telemetry and a11y ONLY; no client decision reads it
//   human?: boolean   // never answered by any automatic rule, on any client
//   format?: string   // "command" | "diff" | "text": a rendering hint for `explanation`; unknown → text
//   reply?: { maxChars, placeholder?, send? }   // the field's words move to the daemon (today `replyCopy`, permission-sheet.ts:439)
// options: z.array(AskOptionSchema).min(1)
```

The answer stays `session/resolve_permission {requestId, optionId, message?, value?}`:
- `message` is accepted with a `reply`-role option only. That option IS the
  refusal-with-words, or a question's answer.
- `value` is accepted with a `field` option only. It replaces `leaseMinutes`.

A malformed answer leaves the ask pending, as today (`permission.ts:15-19`).

### D2. The daemon maps the id back to a meaning

**The requester declares the options.** `PermissionRequest` (core) gains
`options?: AskChoice[]`, where each entry is `{id, label, role, lasting?,
quick?, primary?, danger?, field?, response: PermissionResponse}`.

**The daemon serves them.**
- `permissionOptions(req)` becomes `req.options ?? standardOptions(req)`. The
  standard shell, once-only and default sets move into core, with ONE wording.
- The held ask keeps an `id → response` table. `outcomeToResponse`
  (`permission-map.ts:231-265`) becomes a lookup in it.
- `SHARE_*`, `APP_SYNC_OPTION` and `DESKTOP_LEASE_OPTION` stop being protocol
  constants and become ids private to their tool.

**Core rules checked at raise time**, so a wrong set never reaches a client:
- `lasting` ⇔ `response.scope === "session"` or a durable choice.
- `danger` ⇒ not lasting, not quick, not primary.
- At least one `deny`.
- At most one `quick` per role.
- `field` only on an allow.

**Result:** a new kind is one tool declaring its options. It needs zero edits
in `permission-map`, the router, the sheet, the TUI or the lock screen.

### D3. Clients draw by fields, never by words or kind

One pure view-model per client. Each takes the update's options and returns the
drawable set. On the phone it replaces `sheetOptions`, `responseFor`,
`SheetOptionId`, `OPTION_STYLE` and `askCard`'s fixed actions; in the TUI it
replaces `buildPermissionChoices`.

**Placement (the mockups show it):**
- The `quick` deny is the first capsule.
- Non-lasting allows follow, in the daemon's order. The `primary` one is last,
  with the accent. At most 2 approval capsules; the rest go behind «…».
- `lasting` options and the `reply` option go behind «…».
- A `danger` option sits alone below a separator and opens a second step (D7).

**TUI keys:**
- `y` = the quick allow;
- `a` = the first lasting allow;
- `n` / Esc = the quick deny;
- `t` = reply.

No key ever reaches a danger option.

**Shared safety rules stay in the client, unchanged:**
- first in first out, one ask at a time;
- `ARM_MS` (also re-armed on the danger step);
- a withdrawn ask sends nothing (`DISMISSED`);
- `onAnswerLost` gives the typed words back;
- the reply bound is clamped to `MAX_PERMISSION_REPLY_CHARS`;
- the lease `field` is drawn ONLY when the laptop's own `hostDesktop` bit allows
  it (`permission-router.ts:222-227`). It is never from the wire alone.

### D4. Forward compatibility: an older client draws a new kind correctly with zero code

- **A new kind:** `kind` is an opaque string, so an unknown kind gets the
  generic hand glyph. The options carry everything needed to draw it.
- **A new optional field on an option is dropped by the strip schema.** That is
  harmless for display, but FAIL-OPEN for a safety flag. **Rule:**
  - Every safety flag that exists (`human`, `lasting`, `quick`, `danger`) ships
    in v1 of this shape.
  - Any future option feature that changes what an answer DOES must be named
    in `requires`.
  - A client that does not know a name in `requires` does not draw that option
    and says «1 more option needs a newer tentacle». The other options stay
    answerable.
  - The rule is pinned in `protocol/permission.ts`'s module comment and by a
    test.
- **An unknown `role`:** the option is not drawn.
- **Nothing drawable:** if no allow and no deny is drawable, the client shows
  «Answer this on another device» and sends nothing, so the ask stays pending
  for another client. This is the existing `DISMISSED` path.
- `UPDATE_CLASS.permission_request` stays `blocking`; the fallback is unchanged.

### D5. Auto-accept and the single broker

- **Daemon auto-answer** (`hosted-session.ts:2285-2313,2333`) answers the
  ask's `quick` allow, and only when the ask is not `human`.
  - `human` is set on the daemon by core from the same exhaustive table
    `autoApproves` reads today (`permission.ts:540-562`).
  - No `quick` allow means no auto-answer. That replaces
    `offered.has("allow_once")`.
- **Client auto-accept** (TUI, phone, relay) uses the same rule on the WIRE
  flag:
  - `human` OR the laptop's own tool allowlist means never auto. Both are
    restrictive, so trusting a pod's `human` can only ask MORE. This is the
    same argument as `permission-router.ts:186-188`.
  - This closes the skew hole from Context: a future kind arrives already
    marked `human`.
- **A `danger` option is never answered by any rule:**
  - not auto-accept;
  - not the browser switch;
  - not `browser.autoApprove`;
  - not an A2A/MCP caller (`callerOptions` drops it);
  - not a lock screen.
- **A `danger` option is never remembered.** Core refuses `danger` together
  with `lasting`.
- **Single broker:** unchanged. The answer still flows from the ONE
  `PermissionBroker` → the router → `session/resolve_permission`.
  - The router's `unoffered` check (`permission-router.ts:432-433`) becomes
    "the id is in the update's drawable options".
  - The per-tool id rewriting (`:417-430`) is deleted.
  - Laptop-local asks (hooks trust, hop) are built in the same shape and
    answered through the same broker, with their ids mapped locally.

### D6. Lock screen, notifications and the A2A caller pick `quick`, never the order

**Live Activity, notifications and A2A/MCP callers:**
- Approve sends the option with `role: allow` + `quick`; Deny sends `role:
  deny` + `quick`. Neither depends on position in the list.
- The client re-checks the `quick` invariant: role allow or deny, not lasting,
  not danger, no field.
- If no valid quick allow exists, the button does not appear (CATEGORY_OPEN).
  So a lock screen can never lend a lease, keep an app updated, share
  publicly, or confirm a danger option, whatever order the options arrive in.

**What the daemon marks `quick`, to keep today's behaviour:**
- `allow_once` everywhere;
- the share's secret link;
- every `reject_once`.

Q5 asks whether the secret link should stay a lock-screen answer.

### D7. The danger option

`danger.risk` is the daemon's sentence that names the exact risk.

**Step 1:** the option stands alone, with:
- a glyph drawn by the client (⚠);
- the word RISK;
- its own row below a separator.

**Step 2:** a confirm step that shows:
- the daemon's risk sentence;
- three fixed lines written BY THE CLIENT: «Asked every time, never
  remembered» · «Never auto-accepted, never from the lock screen» · «Release to
  cancel»;
- a deliberate gesture: hold for 1.5 s on the phone, type `share` in the TUI.
  The TUI word is `danger.confirm` reduced to its first word, or «confirm»
  when absent.

The arm delay re-arms on step 2. A withdrawn ask closes step 2 and sends
nothing. Variant A is recommended (Q1); variant B is in the mockups for
comparison. Neither uses hue: glyph, word, position and a second step carry the
meaning (owner is colour-blind).

### D8. Who writes the labels for a pod session (§7 "a pod is not trusted")

1. **Asks about an effect INSIDE the pod** (its shell, its files, its
   containers): the pod daemon writes the options and labels, exactly as it
   already writes `title`/`explanation`. A lying pod gains nothing it does not
   have: the gate is its own, and it could run the command without asking.
   - This is a change: today the laptop TUI shows its OWN label table for pod
     asks.
   - Accepted because every fact that matters for safety is TYPED and drawn by
     the client: role (placement, keys), lasting (behind «…», never quick),
     danger (⚠ RISK + the client's fixed lines), quick (lock screen).
   - A label can mislead about words, not about what the client lets one tap
     do.
2. **Asks whose effect lands on the LAPTOP** are built ON THE LAPTOP with
   laptop-written options, through the single broker:
   - session hop, mount, hooks trust, the lease minutes, any future
     pod-requested laptop effect.
   - A pod option NEVER produces a laptop-side effect.
   - The lease `field` is honoured only behind `hostDesktop` (D3).
   - `human` from a pod can only ask more.
   - Nothing in this design lets a pod-originated prompt create a lasting
     approval on the laptop.
3. **Display hygiene:** labels are one line, bounded (80 chars), stripped of
   control and bidi characters (`apps/mobile/src/display-text.ts:12`
   `sanitizeDisplay`, and the TUI's equivalent). Duplicate labels are
   suffixed with a counter. No `.max()` goes in the schema (blocking update).

### D9. The first consumer: audit #15 (a privileged container's port by link)

`previewTargetOf` (`packages/docker/src/preview-target.ts:140-170`) splits its
refusals for `scope: "link"` into two groups.

**`hard` (stays a refusal):**
- not running, or no container id;
- host network;
- the engine socket mounted;
- privileges that cannot be checked;
- the port not on loopback.

**`risk` (becomes confirmable):**
- `Privileged`;
- `PidMode`, `IpcMode` or `UTSMode` set to host;
- `CapAdd` with a host capability (`HOST_CAPS`, `:28-36`);
- `Devices`;
- seccomp or AppArmor unconfined.

`linkRefusal` (`:46-65`) returns the list of risks instead of the first refusal.

`containerShareAsk` (`packages/tools/src/container-share.ts:21-45`) then
declares, for a risky container:

```ts
options: [
  { id: "deny", role: "deny", label: "Don't share", quick: true, response: { allowed: false } },
  { id: "talk", role: "reply", label: "No, let's talk about it", response: { allowed: false } },
  { id: "link-risky", role: "allow", label: "Share anyway with a secret link…",
    danger: { risk: riskSentence(risks),            // e.g. "This container is privileged: whoever holds
              confirm: "Hold to share anyway" },     //  the link can run code as root on THIS computer…"
    response: { allowed: true, scope: "once" } },
], human: true
```

- No public option is offered for a risky container (Q4).
- The tool re-inspects after the answer. Changed facts mean it asks again,
  never acts on stale approval (time-of-check/time-of-use).
- **Zero client code:** every client already draws `danger` generically. The
  mockups' third ask is exactly this.

## Migration (slices, dependency order)

*— claude-opus-5-5, 2026-12-15*

Every slice keeps `main` green. The wire break lands with BOTH ends in S1, and
the router temporarily derives the old core flags from the new options, so the
phone and TUI UIs keep working until their own slice. One `protocol.d/` note,
written in S1: option `kind` removed, `role` required, `leaseMinutes` →
`value`. `PROTOCOL_VERSION` bumps at merge, so a mixed pair fails cleanly with
`VersionMismatch` at `initialize`.

| # | Slug | What | Deletes | Type · Size · Blast · Suited |
|---|---|---|---|---|
| S1 | `feat/generic-ask-wire` | protocol schema (D1) + `protocol.d` note; core `AskChoice`, `standardOptions`, raise-time checks (D2); daemon `permissionOptions` → declared options + id table; `human`; router passes the id through and keeps a temporary derivation for the old UIs; journey test (below) | `outcomeToResponse` switch, the `SHARE_*`/`APP_SYNC`/`DESKTOP_LEASE` protocol constants, router id rewriting `:417-430` | feat · L · load-bearing · strong model, fresh-context Review |
| S2 | `feat/generic-ask-quick` | daemon auto-answer + live-activity/push notifiers + external callers + phone `la-render`/`live-activity-action`/`push-render`/`notification-action` pick `quick` (D5, D6) | every "first `allow_once`-kind" picker | feat · M · load-bearing · strong model, fresh-context Review |
| S3 | `feat/generic-ask-phone` | one view-model draws options as they come; danger step (variant per Q1); reply copy from the wire | `sheetOptions` per kind, `responseFor`, `SheetOptionId`, `OPTION_STYLE`, `askCard`'s fixed actions, `replyCopy` | feat · M · cross-module · strong model executes, standard Review + simulator QA + App Store build |
| S4 | `feat/generic-ask-tui` | `buildPermissionChoices` → generic; keys by flag; danger step; hooks trust and hop built laptop-side in the generic shape | the 9 per-kind branches of `permission-ui.ts:347-532` | feat · M · cross-module · Sonnet executes, standard Review |
| S5 | `feat/generic-ask-cleanup` | drop the router's temporary derivation and the client-side kind flags (`appSync`, `desktopLease`, `desktopSession` from a NAME); the lease minutes as a generic `field` | `toPermissionRequest` per-tool branches (keeping the laptop allowlist floor of D5) | feat · S · cross-module · Sonnet |
| S6 | `feat/generic-ask-questions` | fold `question_request` / `session/answer_question` into the generic ask (Q3) | the second update and its method, the push "question" special case | feat · M · load-bearing · strong model, fresh-context Review |
| S7 | `feat/generic-ask-web` | the web client draws the pending ask read-only (title, options) with «Answer on your phone»; still never answers | the fixed «Waiting for approval» row | feat · S · contained · Sonnet |
| — | `fix/container-share-privileged` (audit #15, TODO.md:508) | D9: split refusals, declare the danger option; **no client file touched** | — | fix · S · cross-module · Sonnet (needs S1–S4) |

**Core journey test (in S1, kept green across all slices):**
1. A real daemon raises a `container_share` with a danger option, to a fake
   phone (real `initialize` capabilities) and a fake TUI.
2. The phone's lock-screen fake finds no quick allow.
3. Auto-accept is ON and does not answer.
4. The phone answers `link-risky` by id.
5. The tool receives `{allowed:true, scope:"once"}`.
6. The TUI's ask closes on `permission_resolved`.

Red on today's code (no danger option exists); checked for non-vacuity by
mutation: mark the option `quick` → the lock-screen fake must refuse it.

## Failure modes

*— claude-opus-5-5, 2026-12-15*

| Case | How it converges |
|---|---|
| Version skew, an older peer | `PROTOCOL_VERSION` bump → `VersionMismatch` at `initialize`, never a wrong button. |
| Version skew after this shape: a new kind / label / detail | Drawn with zero code (D4). |
| Version skew after this shape: a new behaviour-changing option feature | `requires` → that option is not drawn; the rest are answerable. |
| Version skew after this shape: an unknown role | Not drawn. |
| Version skew after this shape: nothing drawable | «Answer on another device», nothing sent, still pending. |
| Withdrawn ask (answered elsewhere, turn cancelled), including mid danger-step | `DISMISSED` → nothing sent. The step closes, and the typed words are kept by `onAnswerLost` only if they were sent. |
| Stray tap: the ask appears under a moving thumb, or a double tap into step 2 | `ARM_MS` on step 1 AND on step 2. A hold gesture cannot be a tap. |
| Lock screen / notification | Only a valid `quick` option, re-checked by the client: no lease, no keep-updated, no public, no danger, no lasting. Approve still asks Face ID. |
| Auto-accept / browser switch / A2A caller | Never `human`, never `danger`, only `quick`. The `human` flag closes today's skew hole (Context repro). |
| Pod writes misleading labels | Words only. Role, lasting, danger and quick are typed and drawn by the client (D8). Laptop effects are built on the laptop. |
| Pod omits `danger` / `human` on its own ask | The effect is inside the pod, which is already "not trusted" (§7). Laptop asks are never pod-built. |
| Daemon bug: a danger+lasting or quick+danger set | Refused at raise time by core (D2). A client that receives one anyway draws it as danger, not quick, not lasting. |
| Malformed answer (unknown id, `value` on a non-field option, `message` on a non-reply option) | `InvalidParams`, the ask stays pending (as today). |
| Privileged share approved, then the container changes before the tunnel opens | The tool re-inspects. Changed facts → a new ask, never the stale approval (D9). |

## Owner questions (one at a time, each with a recommendation)

*— claude-opus-5-5, 2026-12-15*

1. **Which danger confirmation? (mockups §2c and §3.)**
   - Variant A: a row of its own below a separator, then a step with the risk
     sentence and «hold 1.5 s» (TUI: type the word).
   - Variant B: a dashed capsule in the button row, then two buttons, with
     «Back» on top.
   - *Recommendation: A.* It separates in space AND in time, with a gesture
     that cannot happen by inertia. B is faster but puts the risky button next
     to «Don't share».
   - **Owner 2026-12-15: A.** With one condition: the risk sentence is never a fixed text. The daemon builds `danger.risk` from the facts it has just inspected on THAT container, one clause per fact that holds. Examples: «può raggiungere la tua rete locale» only if its network routes out (not `none`/`internal`); «gira con privilegi sul computer» only for privileged, `host` PID/IPC/UTS or the risky CapAdd; «ha accesso a dispositivi» only for `Devices`. The mockup's «raggiunge la tua rete di casa» was a sample. A test pins each clause to its fact, and a fact that does not hold must never produce its clause. Only the client's three fixed lines are constant (they are always true).
2. **One wording everywhere: the TUI changes «Yes / No» to the daemon's «Allow
   once / Deny» (and «Publish once / Don't publish»…).**
   - *Recommendation: yes.* One vocabulary is the point. The words live in one
     place (core `standardOptions` + each tool).
   - **Owner 2026-12-15: yes, the same words everywhere, and in ENGLISH** (the product's UI language; the Italian in the mockups was only for the owner's review).
3. **Fold the remote agent's question (`question_request`) into the same ask
   (S6)?**
   - *Recommendation: yes, after S1–S4.* Same UI, one fewer update type and one
     fewer method.
   - **Owner 2026-12-17: yes, after S1–S4.**
4. **Audit #15 scope.** Become confirmable: `Privileged`, host
   PID/IPC/UTS, host capabilities, devices, unconfined. Stay hard refusals:
   host network, the engine socket mounted, uncheckable privileges. No PUBLIC
   option for a risky container (link only).
   - *Recommendation: as written.* Host network and the engine socket are not
     "risky", they are "the host itself".
   - **Owner 2026-12-17: EVERYTHING confirmable** (not the recommendation): host network, the engine socket mounted and uncheckable privileges also become confirmable through the danger confirmation (D7 variant A, the risk sentence built from the inspected facts), never refused outright. Still: no PUBLIC option for a risky container (link only) unless the owner decides otherwise.
5. **Lock screen for the container share's secret link.** Today a lock-screen
   Approve (with Face ID) can share by link, because it is the first
   `allow_once`.
   - *Recommendation: keep it `quick` for a normal container* (that is today's
     behaviour; the migration changes nothing silently). A risky one is never
     quick (danger).
   - **Owner 2026-12-17: yes, as today.** All five owner questions are answered; the eval is ready to promote.

## Proposed tasks (NOT added to TODO.md: the owner approves each)

*— claude-opus-5-5, 2026-12-15*

- `feat/generic-ask-wire` (S1) — L · load-bearing
- `feat/generic-ask-quick` (S2) — M · load-bearing
- `feat/generic-ask-phone` (S3) — M · cross-module (App Store build)
- `feat/generic-ask-tui` (S4) — M · cross-module
- `feat/generic-ask-cleanup` (S5) — S · cross-module
- `feat/generic-ask-questions` (S6, if Q3 = yes) — M · load-bearing
- `feat/generic-ask-web` (S7) — S · contained
- `fix/container-share-privileged` (already in TODO.md:508) is re-pointed to
  D9: zero client code after S1–S4.
- Found by this eval, **fixed by S1+S3, not separately** (unless the owner
  wants a hotfix first): the phone never draws «Share PUBLICLY» or «Allow &
  keep updated» (Context repro).

## Implementation

Empty until promoted (AGENTS §10).

## Execution

Empty until promoted.

## Review

*— claude-opus-5-5, 2026-12-15*

Verdict pending the owner's answers to Q1–Q5.

Repros run on 2026-12-15 in `.tentacle/tmp/generic-ask/` (gitignored; their
output is pasted in Context):
- `phone-drops.ts`
- `skew-autoaccept.ts`
- `tui-frames.ts`: REAL `PermissionPrompt` frames via ink-testing-library, both
  themes, for the mockups.

The 30-surface inventory in §B came from a sub-agent sweep. Two of its
citations were spot-checked against the source (`la-render.ts:124-140`,
`external/asks.ts:108-116`).

**Not verified:**
- The exact phone layout of variant A on a real device (simulator QA belongs to
  S3).
- Whether `previewTargetOf`'s `hard`/`risk` split needs more fields than D9
  lists. It must be confirmed against `preview-target.ts` in full when the fix
  is planned.
