# feat/browser-auto-approve — config key that auto-approves browser navigation (and form submits)

> **Status:** done (merged 89b784f4b; live use PASS 2026-12-13)
> **Branch:** `feat/browser-auto-approve`
> Type: feat · **Size:** M · **Blast:** load-bearing (permission routing, single broker) · **Suited:** Opus executes + mandatory fresh-context Review red-teaming the «always ask» set
> **Changelog:** `changelog.d/browser-auto-approve.added.md`
>
> **Superseded by `docs/feat/browser-asks-simplify.md` (S2, S3):** the config rule no longer
> answers anything (S2: the session's auto-accept covers the browser, a site the person allows
> is the toolset's own «Allow on <site> for this session»); the key itself is retired in S3.

## Context

*— claude-opus-5-5, 2026-12-13*

Owner request (2026-12-13): «un parametro in config che autorizzi sempre il
modello a usare il browser tool, default off», scope chosen: «Navigazione +
invio moduli».

Today every consequential browser action raises a `browser_action` ask through
the session's ONE broker; the classifier (`packages/browser/src/classify.ts:175-220`)
asks for: typing into a password / payment field, a form submit (click on a
submit control or `browser_type{submit:true}`), a control with destructive /
payment / consent wording, navigation to a domain this session never visited
(an open, a link's href, a submitting form's action), and the first action on
a tab the user handed over. Nothing persistent can switch the navigation /
submit asks off: the session's live `browser.actions: auto` switch
(docs/feat/browser-ask-switch.md) is per session, set from a surface, and
covers far more (every non-`hard` reason, including «delete» wording and
handed-over tabs).

Wanted: ONE config key, default off, settable per profile, that answers
WITHOUT a person — `navigation` → new-domain navigation; `navigation+forms` →
that + form submits — while the «always ask» set (password/payment typing,
destructive/payment/consent-worded controls, first action on a handed-over
tab) stays un-bypassable. Every auto-approval is visible (tool result note +
the allow-once row on every surface). The host's config only: a pod can never
turn it on (AGENTS §7 «a pod is not trusted»).

**Repro** (2026-12-13, `.tentacle/tmp/browser-auto-approve/repro.ts`, run with `bun repro.ts`):

```ts
import { classifyAction } from "../../worktrees/browser-auto-approve/packages/browser/src/classify.ts";
import { FileConfigSchema } from "../../worktrees/browser-auto-approve/packages/config/src/schema.ts";

const r = FileConfigSchema.safeParse({ browser: { autoApprove: "navigation" } });
console.log(
  "config accepts browser.autoApprove:",
  r.success,
  r.success ? "" : r.error.issues.map((i) => i.message).join("; "),
);
const v = classifyAction({ kind: "open", targetUrl: "https://example.org/", visited: new Set() });
console.log("open new domain verdict:", JSON.stringify(v));
```

```
config accepts browser.autoApprove: false Unrecognized key(s) in object: 'browser'
open new domain verdict: {"ask":true,"hard":false,"reasons":["navigates to a new domain (example.org)"]}
```

The key does not exist, and the verdict carries reasons only as display
strings — no structured category a rule could read.

## Implementation

*— claude-opus-5-5, 2026-12-13*

### Load-bearing assumption

**The eligibility flag the gate sets on a `PermissionRequest` is laptop-internal:
it never crosses the wire in either direction, so only an in-process browser
tool on the user's own host can raise an ask the daemon will answer by config.**
Proof, by the existing twin `browserAuto`:
- core declares it «laptop-internal, never on the wire», set ONLY by the
  browser gate (`packages/core/src/permission.ts:110-118`);
- the daemon's outbound map copies browser fields one by one and never emits
  `browserAuto` (`packages/daemon/src/permission-map.ts:143-148`);
- the laptop rebuilds a pod's request from an allowlist that yields only
  `kind` and the display-only `browserHard` for a browser ask
  (`packages/client/src/permission-router.ts:171-197`).
The new flag rides exactly these rails; both rebuild points get a test that a
wire field of that name is dropped.

### Preconditions

- **Single broker, one path.** The gate asks through the session's broker
  (`packages/tools/src/browser.ts:510-555`, `ask` = `permissions.request` wired at
  `packages/cli/src/wiring.ts:1643-1649`). A daemon-side auto-answer already exists
  for the switch: `autoAnswers` (`packages/daemon/src/hosted-session.ts:2197-2219`)
  → `autoAnswer` resolves `allow_once` through `resolvePermission`, only for an ask
  already SHOWN, so every attached client sees the request/resolved pair
  (`hosted-session.ts:2221-2240`, `settle` emits `permission_resolved` at `:2348-2352`).
  The new rule is one more branch there — no second broker, no new path.
- **Web turns stay human.** `autoAnswers` returns false FIRST for an untrusted
  (web principal) turn (`hosted-session.ts:2198-2203`); the new branch goes after it.
- **Auto-accept never answers a browser ask** (`browserAuto` ignored by
  `autoApproves`, `permission.ts:114-116`; `kind` rebuilt at
  `permission-router.ts:191-192`). Unchanged.
- **Browser tools exist only on the user's host.** The toolset is built only in
  the worker (`packages/cli/src/worker.ts:485-486`) and `startDaemon`
  (`packages/cli/src/serve.ts:756`, offered at `:1056`); `tunnelledAgent` /
  `podSessionHost` / `startStdioDaemon` (`serve.ts:1620-1835`) never build or pass it.
- **Per profile.** `buildAgent(config, …)` (`wiring.ts:1017`) gets the
  profile-applied config per session (`worker.ts:285`,
  `profiles.configFor(ctx.profile)`), and registers the browser tools per agent
  build with `BrowserImageLimits` (`browser.ts:203-213`, `:1237-1250`). Reading the
  key there makes it per profile for free.
- **Config pattern.** A laptop-only section looks like `sessions`
  (`packages/config/src/schema.ts:862`, `resolve.ts:324,1123`, `load.ts:419,1449`;
  profiles share the same settings schema, `schema.ts:435,1046`), documented in
  `packages/config/src/key-docs.ts:1681-1690` with `carried: "no"`.

### Design

**D1 — the key.** `browser.autoApprove: "off" | "navigation" | "navigation+forms"`,
unset = `"off"`. New laptop-only section `browser` in the file/profile schema
(`.strict()`, like `sessions`). `carried: "no"`; never in `carried-settings.ts`.

**D2 — the classifier states the need (pure, `classify.ts`).** `ActionVerdict`
gains `autoNeed?: "navigation" | "forms"`: the LEAST level that covers ALL its
reasons, absent when any reason is in the «always ask» set. Reasons are
categorised where they are pushed:
- new-domain navigation → `navigation`;
- `submits a form` (click on `submits`) → `forms`; `type{submit:true}` (an
  Enter-submit, whose submitter's wording the probe cannot see) → always
  (fix round 1);
- password/payment typing, destructive/payment/consent wording (ANY
  `DESTRUCTIVE_RE` hit, not only `hard` ones), first action on a handed-over tab → always.
So a submit whose form action is a new domain needs `forms`; a submit button
named «Send»/«Invia»/«Accept» always asks (wording). Invariant pinned:
`hard ⇒ autoNeed === undefined`. Plus pure `autoApproveCovers(level, need)`
(`off` covers nothing; `navigation` covers `navigation`; `navigation+forms` covers both).

**D3 — the gate marks, the daemon answers.** `BrowserImageLimits` gains
`autoApprove?: BrowserAutoApprove` (wiring passes `config.browser?.autoApprove`).
`gate` still raises the SAME ask, adding `browserConfigAuto: true` (new
laptop-internal `PermissionRequest` field, doc-commented like `browserAuto`)
only when `autoApproveCovers(level, verdict.autoNeed)`. Off → the request is
byte-identical to today's. In core, `browserConfigAnswers(req)` =
`kind === "browser_action" && browserConfigAuto === true && browserHard === undefined`
(belt and braces: a `hard` ask is never answered by config even if a future
gate bug set the flag). `HostedSession.autoAnswers` checks it right after the
untrusted-turn rule and before the switch.

**D4 — visible.** The answer is the existing `allow_once` through
`resolvePermission` → every surface (TUI, phone, web) sees the
`permission_request` + `permission_resolved` pair, the same row the switch
produces. `autoAnswer` records WHICH rule answered on the ask record
(`autoBy: "browser.autoApprove"`), `settle` passes it to the gate's promise and
the two response mappings (`hosted-session.ts:1949`, `:2073`) set
`PermissionResponse.autoApproved: "browser.autoApprove"` (core type,
laptop-internal, never on the wire). The gate returns a note only when that
field is present, so a person's answer is never mislabelled; the tool result
starts with `note: <title> auto-approved by config browser.autoApprove (<reasons>)`
(masked like the ask). `gate` returns `{ refused } | { note? }`; the five call
sites (`browser.ts:485, 629, 1042, 1102, 1152`) prepend the note.

#### Orchestrator decisions

1. **Daemon answers, gate marks (D3)** — recommended over the gate skipping the
   ask: only the broker path produces the visible allow-once row on every
   surface and keeps one path (§7 single broker). Chosen.
2. **Key name/values** `browser.autoApprove: "off" | "navigation" | "navigation+forms"`. Chosen.
3. **Web-principal turns are NOT answered by config** (untrusted-turn rule stays
   first, as for the switch). Stricter; weakens nothing. Chosen.
4. **Any destructive/consent wording always asks**, even when it also submits
   (owner list says «destructive/payment-worded controls»). Chosen.
5. Independent of the `actions: auto` switch; both may be on; the config rule
   is checked first so the note is accurate. No change to the switch. Chosen.

No choice weakens a §7 trust rule → no owner questions; APPROVED.

### Files

1. `packages/config/src/schema.ts` (+ `resolve.ts`, `load.ts` pass-through like `sessions`), `key-docs.ts` (entry, `carried: "no"`, details naming the always-ask set), `packages/cli/src/config-effective.ts` only if the key-docs test demands a default.
2. `packages/browser/src/classify.ts` — `autoNeed`, `autoApproveCovers`, `BrowserAutoApprove` type.
3. `packages/core/src/permission.ts` — `browserConfigAuto?: true` on `PermissionRequest`, `autoApproved?` on `PermissionResponse`, `browserConfigAnswers`.
4. `packages/daemon/src/hosted-session.ts` — branch in `autoAnswers`, `autoBy` through `autoAnswer` → `settle` → response mapping. `permission-map.ts`: unchanged (test only).
5. `packages/client/src/permission-router.ts`: unchanged (test only).
6. `packages/tools/src/browser.ts` — `BrowserImageLimits.autoApprove`, gate mark + note.
7. `packages/cli/src/wiring.ts:1643` — pass `config.browser?.autoApprove`.
8. `changelog.d/browser-auto-approve.added.md`.

No protocol change (no wire field, no new update kind) → no `protocol.d/` note.

### Failure modes

- **Pod sets it.** A pod's config never reaches a host toolset (no browser tools in pod daemons); a wire `browserConfigAuto` is dropped by the allowlists → the laptop prompts. Tested.
- **Config unset / invalid value.** Unset = off. Invalid → the config load fails loudly like any strict-schema error (never silently «on»).
- **Mixed reasons** (new domain + handed-over tab, submit + «Delete») → `autoNeed` absent → asks.
- **No asker** (`ask === undefined`) → unchanged refusal; config never approves without the broker.
- **Untrusted turn / ask not shown / no `allow_once` offered** → not auto-answered → a person decides, no note (D4).
- **Profile switch mid-session** → the next agent build reads the new profile's value; an ask already pending keeps its flag (answered at once anyway).
- **Race with a person's answer** → `resolvePermission` first-wins (`hosted-session.ts:2242-2258`); auto-answer is synchronous on show, so it wins; note only when it did.

### Tests

All red first on current code (the property assertion, not an import error).
- `packages/browser/test/classify.test.ts`: table — each reason (new-domain open, link href, submit click, `type{submit}`, submit to new-domain action, password, card, `cc-*`, one-time-code, payment word, destructive word, consent word, handed-over first action, scroll) × each level → covered vs asks; `hard ⇒ autoNeed undefined` over the whole table. Mutation: map handed-over to `navigation` → red.
- `packages/core/test/browser-switches.test.ts`: `browserConfigAnswers` truth table incl. `browserHard` set + flag → false.
- `packages/tools/test/browser-switches.test.ts` (or `browser-actions.test.ts`, `SpyBroker`-style requester): level `off` → request deep-equals today's (no new key) for every asking action; `navigation` / `navigation+forms` → flag only on covered verdicts; note present iff response has `autoApproved`; a person's allow → no note.
- `packages/daemon/test/browser-switches.test.ts` (journey, real `HostedSession`, fake client with real `initialize`): config `navigation+forms`, the model opens a new domain and submits a form → both run with no client answer, the attached client sees request+resolved(allow_once), result carries the note; then a password type and a «Delete» click → the client is asked, nothing runs until answered. Web-principal turn → asked. Mutation: drop the untrusted-turn ordering or the `browserHard` conjunct → red.
- Pod: `permission-router` test — a wire update with `browserConfigAuto: true` → rebuilt request lacks it; `permission-map` test — a request with the flag → update lacks it.
- `packages/config/test/key-docs.test.ts` / schema test: key accepted at top level and in a profile; bad value rejected.

## Execution

*— claude-opus-5-5, 2026-12-13*

**Load-bearing check re-run: holds.** `permission.ts:110-118` (`browserAuto`
laptop-internal), `permission-map.ts:143-148` (browser fields field by field,
no slack), `permission-router.ts:186-197` (only `kind` + string `browserHard`
for a browser ask). New guards pin the new flag on both rebuild points.

**Repro after** (same script as Context):
```
config accepts browser.autoApprove: true
open new domain verdict: {"ask":true,"hard":false,"autoNeed":"navigation","reasons":["navigates to a new domain (example.org)"]}
```

**As built, in order:**
1. `browser/src/classify.ts` — `autoNeed`, `AutoNeed`, `BrowserAutoApprove`,
   `autoApproveCovers`; `always` set by password/card typing, ANY
   `DESTRUCTIVE_RE` hit, handed-over first action; `forms` by any submit.
   RED shown first on a stub (6 property fails), then green.
   `classify.test.ts:25` updated (its full-verdict `toEqual` now carries `autoNeed: "forms"`).
2. `core/src/permission.ts` — `PermissionRequest.browserConfigAuto`,
   `PermissionResponse.autoApproved`, `browserConfigAnswers` (incl. the
   `browserHard === undefined` conjunct).
3. `daemon/src/hosted-session.ts` — `autoAnswers`: config branch after the
   untrusted-turn rule, before the switch; `PendingAsk.autoBy`, set only in
   `autoAnswer` when `browserConfigAnswers`; `settle` → `registerAsk` resolve
   → both response mappings via `withAutoBy` (label only on an approval).
4. `tools/src/browser.ts` — `BrowserImageLimits.autoApprove`; gate adds
   `browserConfigAuto` iff `!hard && autoApproveCovers(level, autoNeed)`; note
   `note: <title> auto-approved by config browser.autoApprove (<reasons>)`
   (masked strings) only when the answer has `autoApproved`.
5. `cli/src/wiring.ts` — passes `config.browser?.autoApprove`.
6. Config: `schema.ts` (`browser` section, `.strict()`), `resolve.ts`,
   `load.ts` pass-through, `key-docs.ts` (section + leaf, `carried: "no"`,
   `default: off`, details name the always-ask set), `profile-session.ts`
   (`browser: "session"` + in `SESSION_CONFIG_KEYS`, so `/profile` applies it
   from the next agent build), `docs/guide/configuration.md` regenerated
   (`bun run docs:config`), `key-docs.test.ts` T2b list + `browser.autoApprove`.
7. `changelog.d/browser-auto-approve.added.md`.

**Drift from Implementation (and why):**
- **Gate signature unchanged; no five-site edit.** Instead of `gate` returning
  `{refused}|{note?}` and five call sites prepending, `gate` pushes the note
  into a per-call `WeakMap<ToolContext, string[]>` and the shared `run`
  wrapper prepends it to whatever the call returns (also an error after an
  approved action). Same contract (note iff config answered), smaller diff,
  and the nested reopen-then-act case gets both notes.
- **Level carried per build by a wrapped asker.** `tools(limits)` wraps
  `limits.ask` (only when the level is not `off`) and maps that wrapper →
  level in a `WeakMap`, so the nine tool factories keep their `ask` signature.
  `off`/unset passes the broker's own asker unchanged (request byte-identical).
- **Profile scope:** the plan said «per profile for free»; a LIVE `/profile`
  switch also needed `browser` in `PROFILE_KEY_SCOPE` (compile-time
  exhaustive) and `SESSION_CONFIG_KEYS`. Added as `session`.
- Extra journey case J5: the `actions: auto` switch's answer is never labelled
  as config.

**Tests (all touched files green: 954 + 124 cli config/profile, 0 fail):**
`browser/test/classify-auto-approve.test.ts` (17-row table × 3 levels, hard ⇒
no need), `core/test/browser-switches.test.ts` (`browserConfigAnswers` truth
table), `tools/test/browser-auto-approve.test.ts` (off ≡ today, mark per level,
note iff `autoApproved`, per-call note, no asker → refused),
`daemon/test/browser-auto-approve.test.ts` (journey J1–J5: real
`SessionHost`/`HostedSession`, real browser toolset, fake hub, in-process
attachment), pod guards in `client/test/browser-action-permission.test.ts` and
`daemon/test/permission-map-browser-hard.test.ts` (green on old code by
design: they pin the existing allowlists against the new field name),
`config/test/browser-auto-approve.test.ts`.

**Mutations (each applied, test run, reverted):**
| Mutation | Result |
|---|---|
| classifier: handed-over not in always set | 2 fail (classify-auto-approve) |
| core: drop `browserHard` conjunct | 1 fail (core) · J4 fail (daemon) |
| daemon: drop config branch of `autoAnswers` (= pre-feature daemon) | J1 fail |
| daemon: config rule before the untrusted-turn rule | J3 fail |
| daemon: `autoBy` on every auto-answer | J5 fail |
| tools: mark every non-hard ask | 10 fail |
| tools: note on every approval | 2 fail |

Lint: `biome check` on every changed file clean. Typecheck: no error in any
touched file (pre-existing, unrelated errors in this worktree: `apps/mobile`
missing deps, `agent` a2a `URL`/`RequestInfo`, `cli/test/serve-mcp-e2e`).
No protocol change (no wire field, no update kind) → no `protocol.d/` note,
`protocol.json` untouched. Full gate: left to the orchestrator's script.

**Live use:** not reachable by the agent (needs the owner's Chrome with the
extension). Stays `execution` until the owner sets
`"browser": { "autoApprove": "navigation+forms" }`, asks the model to open a
new site and submit a search form by clicking its button, and sees the
allow-once rows + the note, while a «Delete» click and an Enter-submit still ask.

### Fix round 1

*— claude-opus-5-5, 2026-12-13*

- **Review r1 MEDIUM (Enter-submit bypasses the wording rule) — FIXED.**
  `packages/browser/src/classify.ts` (the `type && submit` branch): an
  Enter-submit now sets `always` instead of `forms`. Root cause: the probe's
  `ElementFacts` (`link-schema.ts:70`) carry no name for the form's submitter,
  so no wording check can vet what Enter fires; the reviewer's second option
  (keep `type{submit}` out of `forms`) is the only sound one without a new
  probe field. **Drift from D2:** `type{submit:true}` → always (Design list
  amended). Docs follow: `key-docs.ts` details, the changelog fragment.
- Tests: `classify-auto-approve.test.ts` «type submit» → `always`, new case
  «Enter-submit in a message composer»; `tools/test/browser-auto-approve.test.ts`
  «a type with submit» → never marked. RED before the fix (3 fail: those
  three), green after (171 pass across the 14 browser/tools/core/daemon/client
  files covering `autoNeed`, plus config 48 pass).
- Mutation: `always = true` → `forms = true` in that branch → the same 3 RED;
  reverted, green.

### Live use (2026-12-13)

*— claude-opus-5-5, 2026-12-13 (orchestrator)*

Owner's OK in advance («accendila quando hai fatto»): profile gab `"browser": { "autoApprove": "navigation+forms" }` (config backup `config.jsonc.bak-1213-autoapprove`), assistant daemon 0.14.0+28b105a3. Via the daemon MCP: `browser_open https://it.wikipedia.org` → no ask on the phone; result `note: Open https://it.wikipedia.org auto-approved by config browser.autoApprove (navigates to a new domain (wikipedia.org))` + `opened tab … · Wikipedia, l'enciclopedia libera · loaded`. **PASS.**

## Review

**Verdict: REQUEST-CHANGES** (round 1)

*— claude-opus-5-5, 2026-12-13* (fresh context; same model family as the plan author, different from the executor)

**Findings**
1. **MEDIUM — the «always ask» wording rule is bypassed by an Enter-submit.**
   `packages/browser/src/classify.ts:232-235` marks `type{submit:true}` as
   `forms` without any `DESTRUCTIVE_RE` check (the wording test runs only for
   `click`, `:236-248`). Under `navigation+forms` the model types a message
   into a chat/e-mail composer, or the repo name into a «type the name to
   delete» box, with `submit: true` → `autoNeed: "forms"` → answered by config,
   while `key-docs.ts` (browser.autoApprove details) promises «send»/«delete»
   always ask. Fix: under `type{submit}`, run the wording check on the field's
   (and, if the probe can name it, the form submitter's) label, or keep
   `type{submit}` out of `forms` entirely; add the case to the classify table.

**Gate:** `bun run test` 27381 pass · 24 skip · 0 fail (no skip added by the diff);
`bun run lint` clean; `bun run typecheck` clean; touched files 130/130.

**Mutations (all RED, reverted, tree clean):** config check moved before the
untrusted-turn rule → J3 red; `browserHard` conjunct dropped → core + J4 red;
handed-over not `always` → classify red; note on any allow → tools note tests red.

**Attacks tried:** pod-planted `browserConfigAuto` (both rebuild points drop it,
tested) — holds; web-principal turn — holds; `allow_once` not offered →
`autoAnswer` returns before labelling — holds; person's allow mislabelled —
holds (`autoBy` only set in `autoAnswer`); privacy grep of the diff — nothing.

### Round 2

**Verdict: APPROVE**

*— claude-opus-5-5, 2026-12-13*

- Finding 1 (Enter-submit bypass): FIXED — `classify.ts:232-238` makes
  `type{submit}` always-ask; key-docs and changelog updated. Mutation
  (back to `forms = true`) → 3 red (classify «type submit», «Enter-submit in a
  message composer», tools «a type with submit»); reverted, tree clean.
- Regressions: click-submit still `forms` (tests green); gate
  `bun run test` 27382 pass · 24 skip · 0 fail; lint clean; typecheck clean.
