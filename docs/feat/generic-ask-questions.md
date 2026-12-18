# feat/generic-ask-questions — A remote agent's question becomes an ordinary ask (generic-ask S6)

> **Status:** implementation (APPROVED — orchestrator, delegated by the owner 2026-12-17)
> **Branch:** `feat/generic-ask-questions`
> **Type:** feat · **Size:** M · **Blast:** load-bearing · **Suited:** Opus executes; fresh-context Review is mandatory (protocol break, single broker, auto-accept, external callers)
> **Changelog:** `changelog.d/generic-ask-questions.changed.md`
> **Parent design:** `docs/feat/generic-ask.md` (D1–D9, § Migration S6, § Failure modes, § Owner questions). This doc decides nothing the parent decided; it only plans S6.

## Context

*— claude-opus-5-5, 2026-12-18*

The owner promoted generic-ask on 2026-12-17 and answered Q3: «fold
`question_request` into the same ask, after S1–S4». S1–S5 are merged
(`git log`: `21f0db2e9 Merge branch 'feat/generic-ask-cleanup'`).

**Today a remote agent's question is a second ask type.** It shows the same UI
(a reply field + Skip) but has its own wire type and its own method:
- the update `question_request` (`packages/protocol/src/question.ts:45-72`),
  blocking (`packages/protocol/src/updates.ts:675`);
- the method `session/answer_question` (`packages/protocol/src/methods.ts:275`,
  `question.ts:76-85`);
- the push field `PushAsk.question` (`packages/protocol/src/push.ts:229-235`).

So every client and the daemon keep a special case, beside the generic path S1–S5
built:
- daemon: `askTypeOf` (`packages/daemon/src/hosted-session.ts:416-418`), the
  options-check exemption (`:426`), the reply set (`:2138-2142`), the refusal of
  `resolve_permission` on a question (`:2474-2479`), `answerQuestion`
  (`:2517-2538`), `toQuestionRequestUpdate` / `toAskUpdate` / `QUESTION_CHOICES`
  / `choicesOf` (`packages/daemon/src/permission-map.ts:125-185`), the push
  special case (`packages/daemon/src/push-notifier.ts:325-341`), the watch list
  (`packages/daemon/src/watch-queue.ts:51`), the RPC route
  (`packages/daemon/src/connection.ts:717,1407-1410`);
- client: the router builds a question's options itself (`packages/client/src/permission-router.ts:191-205`,
  its own comment says «deleted when questions become ordinary asks, S6»),
  rebuilds the request (`:262-273`), decides the answer (`:457-468`) and flags
  the send (`:530`); `RemoteClient` sends `session/answer_question`
  (`packages/client/src/remote-client.ts:6100-6110`) and has its own words rule
  (`:6156-6160`); plus `remote-session.ts:3131,3251`, `session-reducer.ts:246,323`,
  `mapping.ts:484`;
- phone: `permission-sheet.ts:394-400` (its own Skip/Answer… set),
  `notification-action.ts:332-337` (refuses every banner action on a question);
- TUI: `ask-menu.ts:39-60` (`questionChoices`);
- CLI: `log-events.ts:375-385`; protocol `watch.ts:81,140`.

**Repro (2026-12-18, on this branch = `main` at `21f0db2e9`):**
`<repo root>/.tentacle/tmp/generic-ask-questions/repro.ts` (run from the worktree root;
imports the worktree's packages by relative path):

```ts
const W = "../../worktrees/generic-ask-questions/packages";
const core = await import(`${W}/core/src/index.ts`);
const protocol = await import(`${W}/protocol/src/index.ts`);
const map = await import(`${W}/daemon/src/permission-map.ts`);
const req = { kind: "question", tool: "a2a:helper", level: "ask", title: "helper asks",
  detail: "Remote question: which branch?", input: {}, reply: { maxChars: 4000 } };
const u = map.toAskUpdate("r1", "c1", req);
console.log("update type:", u.type, "| has options:", "options" in u);
console.log("question_request known:", protocol.KNOWN_UPDATE_TYPES.includes("question_request"),
  "| class:", protocol.UPDATE_CLASS.question_request);
console.log("answer method:", protocol.Method.AnswerQuestion);
console.log("kind from tool a2a:helper:", core.kindOfTool("a2a:helper"),
  "| external may answer kind 'tool':", core.externalMayAnswer("tool"));
```

```
update type: question_request | has options: false
question_request known: true | class: blocking
answer method: session/answer_question
kind from tool a2a:helper: undefined | external may answer kind 'tool': true
```

The last line is why S6 is not a mechanical rename: the question's wire `tool`
is `a2a:<name>` (`packages/agent/src/harness/permissions.ts:297-299`), which the
laptop table does not know. Today that is harmless, because a question never
reaches the external adapter (`askOf` takes only a `PermissionRequestUpdate`,
`packages/daemon/src/external/asks.ts:66-75`). Once a question IS a
`permission_request`, it would be rebuilt as kind `tool`, which an external
caller may answer (`packages/core/src/permission.ts:258-260`), while the
question is `owner-only` (`permission.ts:243-245`). OD1 closes this.

## Implementation

*— claude-opus-5-5, 2026-12-18* · **APPROVED** (orchestrator decisions below; none weakens an AGENTS §7 trust rule — OD1 keeps one that a naive fold would break)

### Load-bearing assumption

**The generic ask already carries everything a question needs, with no new
field:** a `reply`-role option whose chosen id brings the person's words
(`message`) to the asker, plus a quick `deny` for Skip.
- The daemon hands `message` to the requester for ANY reply-role choice,
  whatever its `allowed`: the reply set is built from `role === "reply"`
  (`hosted-session.ts:2141`), `resolvePermission` accepts `message` only for that
  set (`:2486-2491`), and the requester gets `{...decision, message}`
  (`hosted-session.ts` the `decided.then` at `:2070-2101`, which returns
  `message !== undefined ? { ...decision, message } : decision`).
- Core already requires a reply option's response to be a refusal
  (`packages/core/src/ask-choices.ts:338-340`). That fits a question: an answer
  is text, never an approval (`harness/permissions.ts:276-278`). So the asker
  reads the answer by the PRESENCE of `message`, not by `allowed` (OD2).
- Auto-accept cannot answer it, for two independent reasons: no allow option at
  all (the daemon auto-answers only the quick allow, `hosted-session.ts:2430-2433`,
  `quickAllow` `:438-440`), and `human: true` (`toPermissionRequestUpdate` sets
  it from `autoApproves`, `permission-map.ts:66`; core excludes `question`,
  `packages/core/src/permission.ts:593`).

### Preconditions

- **Wire option shape (S1)**: `role` is an open string, `reply` carries
  `maxChars` / `placeholder` / `send` (`packages/protocol/src/permission.ts:51-77,199-207`).
  No new field is needed (D4: no `requires`).
- **Answer**: `session/resolve_permission {optionId, message?}`
  (`permission.ts:259-273`); a malformed answer leaves the ask pending.
- **Same settle channel**: questions already settle with `permission_resolved`
  (`question.ts:11-13`); first-wins and the keyed re-send are the same machine
  (`hosted-session.ts:2470-2482`).
- **Laptop floor (D5)**: the router and the external adapter rebuild the kind
  from the TOOL name through ONE table, `kindOfTool`
  (`packages/core/src/ask-kind.ts:16-29`), never from the wire `kind`.
- **Single broker**: unchanged. The answer still flows broker → router →
  `session/resolve_permission` (`remote-client.ts:6097-6120`). This slice
  REMOVES the second send path (`answer_question`).
- **Persistence**: the sidecar stores `PendingPermission` records, not updates
  (`packages/daemon/src/daemon-state-file.ts:343-382`), and a question is never
  resumable (`hosted-session.ts:2021-2023`). No on-disk format changes.
- **Version policy**: pre-public, breaking allowed; a `protocol.d/` note, never
  an edit of `PROTOCOL_VERSION` (AGENTS §7). Push is not gated by `initialize`
  (`packages/protocol/src/version.ts:68-76`, note 28): an older app gets a
  generic ask push, which S3's phone already draws by options.

### Design

The question becomes a `permission_request` with `kind: "question"` and its own
declared options, built ONCE in core. Every surface then draws it with the
generic path S3/S4 already ship. Owner decisions honoured: Q2 (one English
wording: «Answer…», «Skip», «Your answer», «Send answer» — today's words,
`permission-router.ts:196-205`); Q1/Q4/Q5 do not touch a question (it has no
danger option and no allow, so nothing on a lock screen can grant anything).

1. **Core** (`packages/core/src/ask-choices.ts`): `questionChoices(): AskChoice[]` =
   - `{ id: "skip", role: "deny", label: "Skip", quick: true, response: { allowed: false } }`
   - `{ id: "answer", role: "reply", label: "Answer…", response: { allowed: false } }`

   It passes `validateAskChoices` unchanged. Plus `REMOTE_QUESTION_TOOL =
   "a2a_question"` in `core/src/permission.ts`, mapped in `KINDS`
   (`ask-kind.ts:16-24`) to `"question"` (OD1).
2. **Agent** (`harness/permissions.ts:296-315`): `askRemoteQuestion` raises
   `tool: REMOTE_QUESTION_TOOL`, `options: questionChoices()`,
   `reply: { maxChars: 4000 }`; the agent's name stays in `title` and `agent`.
   It returns the answer when `response.message` is present (trimmed, non-empty)
   and not `dismissed` — no longer gated on `allowed` (OD2).
3. **Protocol**: delete `question.ts` (`QuestionRequestUpdateSchema`,
   `AnswerQuestion*`, `QUESTION_*_OPTION`), `Method.AnswerQuestion`, the union
   member and `UPDATE_CLASS.question_request` (`updates.ts:607,675`),
   `PushAsk.question` (`push.ts:229-235`), the watch union member
   (`watch.ts:81,140`). The reply bound (OD3): move the answer ceiling into
   `permission-reply.ts` as `MAX_ASK_REPLY_CHARS = 4000` with
   `AskReplyTextSchema`, used by `ResolvePermissionParams.message`;
   `PermissionReplyTextSchema` (2000) stays for `denialReply`
   (`session.ts:132`). A `protocol.d/generic-ask-questions.md` note.
4. **Daemon**: a question runs the ordinary path. `askTypeOf`, the
   `invalidAskOptions` exemption, `toQuestionRequestUpdate`, `QUESTION_CHOICES`,
   the `choicesOf` special case, the `replyable` branch, the
   `resolvePermission` refusal and `answerQuestion` + its RPC route are deleted.
   `toPermissionRequestUpdate` advertises `reply.maxChars` from the request
   (`min(req.reply?.maxChars ?? MAX_PERMISSION_REPLY_CHARS, MAX_ASK_REPLY_CHARS)`
   when a reply option exists, with `placeholder`/`send` from the request's
   `reply` copy or `REPLY_COPY`). `resolvePermission` checks
   `message.length <= ask.update.reply.maxChars` (InvalidParams, ask stays
   pending — the check `answerQuestion` did at `:2531-2533`, now for every ask).
   The push notifier drops its question branch: the generic branch already
   carries `pushAskOptions` (Skip only) and `reply`.
5. **Client**: the router's question branches go (`askViewOf`,
   `toPermissionRequest`, `decide`, the `question` flag on `send`);
   `toPermissionRequest` gets kind `question` from `kindOfTool(update.tool)`, so
   web/phone displays that read `req.kind === "question"`
   (`apps/web/src/web-asks.ts:63`, `apps/mobile/src/workflow-run-controller.ts:169`)
   keep working without reading the wire `kind`. The reply clamp is
   `min(update.reply.maxChars, MAX_ASK_REPLY_CHARS)` (`permission-map.ts:20-30`:
   one `normalizeAskReply`). `RemoteClient.sendAnswer` loses the
   `answer_question` branch; the words rule at `:6156-6160` becomes the
   generic one (words with the reply option). `remote-session`,
   `session-reducer`, `mapping`: the `question_request` cases go.
6. **Surfaces**: phone `permission-sheet.ts:394-400` and TUI
   `ask-menu.ts:39-60` lose their question sets (the request carries
   `options`); `notification-action.ts:332-337` loses its refusal, so a banner
   Deny sends the quick deny = Skip (OD4); CLI `log-events.ts:375-385` goes (the
   generic case prints the option names).

#### Orchestrator decisions

- **OD1 — the question's wire tool is a fixed name the laptop table knows.**
  *Recommended and taken:* `REMOTE_QUESTION_TOOL = "a2a_question"` → `kindOfTool`
  → `question`. So the laptop floor (router) and the external adapter
  (`askOf`) both see kind `question`: never auto-accepted on the laptop, and
  `owner-only` for an A2A/MCP caller (`permission.ts:243-245`) — exactly
  today's rights. *Rejected:* keep `a2a:<name>` — the external adapter would
  rebuild kind `tool` and let a caller in `both` mode Skip the owner's question
  (the repro's last line): a weakened §7 rule. *Rejected:* read the wire `kind`
  — contradicts D3/D5 (no client decision reads it).
- **OD2 — the answer option is a reply-role refusal; the asker reads the words
  by presence.** *Recommended and taken:* keeps core's rule that only an allow
  may allow (`ask-choices.ts:338-343`) and matches D1 («that option IS the
  refusal-with-words, or a question's answer»). *Rejected:* an allow-role answer
  with a message — breaks the S1 rule that `message` rides a reply option only,
  and makes a question look approvable by the quick-allow paths.
- **OD3 — one ask-reply ceiling of 4000 on the wire, each ask's own bound
  enforced by the daemon.** *Recommended and taken:* a question keeps its 4000
  (no behaviour change); an ordinary refusal stays 2000 because the daemon
  advertises and checks 2000 for it. *Rejected:* cut answers to 2000 — a silent
  behaviour change.
- **OD4 — a lock-screen / notification Deny skips a question.** *Recommended and
  taken:* the parent's D6 makes every deny-kind option quick, and Skip only
  withholds text (the remote is not answered). No Approve appears (no allow).
  Today the banner refuses every action on a question (`notification-action.ts:332-337`);
  after S6 that special case would be the only per-kind rule left on the lock
  screen. *Rejected:* keep Skip off the lock screen — a per-kind rule, which
  the generic design removes.

### Files

In dependency order (protocol → core/agent → daemon → client → cli/tui/phone):

1. `packages/protocol/src/question.ts` (delete), `permission-reply.ts`,
   `permission.ts` (module comment: a question is an ordinary ask),
   `updates.ts`, `methods.ts`, `push.ts`, `watch.ts`, `index.ts`;
   `protocol.d/generic-ask-questions.md` (new note). `schema/protocol.json` is
   regenerated at merge (`bun run protocol:bump`), never hand-edited.
2. `packages/core/src/ask-choices.ts`, `permission.ts`, `ask-kind.ts`.
3. `packages/agent/src/harness/permissions.ts`.
4. `packages/daemon/src/permission-map.ts`, `hosted-session.ts`,
   `connection.ts`, `push-notifier.ts`, `watch-queue.ts`.
5. `packages/client/src/permission-router.ts`, `permission-map.ts`,
   `remote-client.ts`, `remote-session.ts`, `session-reducer.ts`, `mapping.ts`.
6. `packages/cli/src/log-events.ts`; `packages/tui/src/ask-menu.ts`;
   `apps/mobile/src/permission-sheet.ts`, `notification-action.ts`.
7. Tests (below); `changelog.d/generic-ask-questions.changed.md`.

The web allowlist test (`packages/daemon/test/web-allowlist.test.ts:89`) and
`device-accept-web.test.ts:233` name the removed method / type: update them to
the remaining truth (the web still never answers).

### Failure modes

| Case | How it converges |
|---|---|
| Version skew: an older client/daemon | `PROTOCOL_VERSION` bump at merge → `VersionMismatch` at `initialize`. |
| An older phone gets a question push (push is not version-gated) | It is an ordinary ask push (Skip + `reply`): S3's generic sheet draws it; its banner Deny sends `skip` by id, which a new daemon accepts. |
| Auto-accept ON (daemon, TUI, phone, relay) | No allow option → no quick allow → nothing to send; and `human: true`; and the laptop floor kind `question` (`autoApproves` false). Three independent stops. |
| External A2A/MCP caller in `both` mode | `askOf` → kind `question` (OD1) → `owner-only` → `callerMayAnswer` false; nothing sent. |
| A pod raises a question under another tool name | The effect is inside the pod (D8). It has no allow option, so no rule can approve it; at worst a person sees its words. |
| Answer longer than the ask's `reply.maxChars` | Client clamps first; a forged one → `InvalidParams`, the ask stays pending. |
| Blank answer | *(corrected in Execution)* The surfaces turn a blank field into Skip (TUI, phone sheet `sendReply` → `ignored`). A blank words payload that does reach the router normalizes to nothing and the reply option goes out with no `message`, which the asker reads as no answer (OD2: by presence) — the same effect as Skip, as before S6. A forged blank `message` fails `AskReplyTextSchema` → InvalidParams, the ask stays pending. |
| Withdrawn mid-typing (the remote gave up, turn cancelled) | `permission_resolved` → `DISMISSED`, nothing sent; `onAnswerLost` returns the words only if they were sent. |
| No attached client declared `permission_request` | The ordinary blocking fallback (`blockingUnsupported`) refuses at once → `askRemoteQuestion` returns `undefined`, as the old `question_request` fallback did. |
| Daemon restart with a question pending | Not resumable (`hosted-session.ts:2021-2023`): closed honestly, as today. |
| Two clients answer | First-wins; the loser gets `PermissionNotPending`, or success on an identical keyed re-send. |

### Tests

Red first, each on the property's assertion (never an import error): write the
new tests against the generic types BEFORE deleting `question.ts`, so they fail
on `type === "question_request"` / a missing `options`.

- **Core** `packages/core/test/ask-choices.test.ts`: `questionChoices()` passes
  `validateAskChoices`, has exactly one quick (deny), no allow, one reply;
  `kindOfTool(REMOTE_QUESTION_TOOL) === "question"`,
  `externalMayAnswer("question") === false`.
- **Agent** (harness test beside `permissions.ts`): `askRemoteQuestion` returns
  the words for `{allowed:false, message}`; `undefined` for no message, blank,
  or `dismissed`. Mutation: gate on `allowed` again → red.
- **Daemon** — rewrite `packages/daemon/test/question-ask.test.ts` on the real
  `SessionHost` + `Connection`: the question streams as `permission_request`
  (kind `question`, `human`, options skip/answer, `reply.maxChars` 4000);
  `resolve_permission {answer, message}` reaches the child; `skip` → `undefined`;
  `message` with `skip` → InvalidParams, still pending; 4001 chars →
  InvalidParams; `session/answer_question` → `MethodNotFound`; auto-accept ON
  does not answer it; `askOf` + `callerMayAnswer` → false. Mutations: drop the
  `KINDS` entry → the caller test is red; mark the reply option `quick`/allow →
  the auto-accept test is red.
- **Push** `push-notifier.test.ts`: a question's push = generic ask
  (options = Skip only, `reply.maxChars`, no `question`).
- **Client** `permission-router.test.ts` / `-generic.test.ts`,
  `question-map.test.ts`: a question update routes as an ordinary ask; the
  reply option with words sends `resolve_permission` with `message` (never
  `answer_question`); a 4000-char answer survives the clamp, 4001 is clamped.
- **Phone** `notification-action` test: a banner Deny on a question sends
  `skip` by id; no Approve. **TUI** `permission-question*.test.*`: frames of a
  question drawn by the generic menu with the same English words.
- **Protocol**: `forward-compat.test.ts` / `question.test.ts` updated
  (question.test.ts deleted with its module); `version.test.ts` untouched (the
  number moves at merge).

**Core journey (AGENTS §8), new file `packages/daemon/test/generic-ask-questions-journey.test.ts`**,
built on `generic-ask-journey.test.ts`'s rig (real `SessionHost` + `Connection`
per client, the phone a real `RemoteClient` with its real principal and real
`initialize`, the terminal a token `RemoteClient`, a raw observer):

*A remote agent asks the person a question during a session → the phone sees
an ordinary ask with «Skip» and «Answer…», the lock-screen projection offers
only Skip, auto-accept and an external caller cannot answer → the person types
the answer on the phone → the asking child receives the words, and the
terminal's prompt closes on `permission_resolved`.*

Cross-cutting rules it crosses: the blocking fallback (one class now), the
single broker / permission routing, auto-accept (ON in the test), the external
caller's `owner-only` rule. Red on today's code (the update is
`question_request`, no `options`). Non-vacuity by mutation: remove the
`KINDS` entry → the external-caller step must go red; give the answer option
`role: "allow", quick: true` → the auto-accept step must go red.

## Execution

*— claude-opus-5-5, 2026-12-18*

**Load-bearing check (re-run first): holds.** The reply set is built from
`role === "reply"` (`hosted-session.ts` `registerAsk`), `resolvePermission`
takes `message` only for it, and the requester gets `{...decision, message}`.
Repro on the base commit (output above, unchanged): `question_request`,
`session/answer_question`, `kindOfTool("a2a:helper") === undefined`.

**Red first** (each on the property's assertion, before any production edit):
- core `packages/core/test/ask-question.test.ts`: `Expected "a2a_question", Received undefined`.
- agent `packages/agent/test/remote-question.test.ts`: `Expected "a2a_question", Received "a2a:acme"`; `Expected "release-1", Received undefined`.
- journey `packages/daemon/test/generic-ask-questions-journey.test.ts`: `Expected "permission_request", Received "question_request"`.

**As built, in plan order** (protocol → core/agent → daemon → client → surfaces):
1. Protocol: `question.ts` + its test deleted; `Method.AnswerQuestion`, the
   union member, `UPDATE_CLASS.question_request`, `PushAsk.question`, the watch
   member gone (`WatchState.pending` is `PermissionRequestUpdate[]`);
   `MAX_ASK_REPLY_CHARS = 4000` + `AskReplyTextSchema` in `permission-reply.ts`,
   used by `ResolvePermissionParams.message`. `protocol.d/generic-ask-questions.md`.
   `protocol.json` regenerated with `bun run schema:export` (not the bump).
2. Core: `questionChoices()`, `QUESTION_REPLY_COPY` (`ask-choices.ts`),
   `REMOTE_QUESTION_TOOL = "a2a_question"` (`permission.ts`), `KINDS` entry.
3. Agent: `askRemoteQuestion` raises the fixed tool with core's options and the
   question's reply words; the answer is read by the presence of `message`.
4. Daemon: `askTypeOf`, the options-check exemption, `toQuestionRequestUpdate`,
   `toAskUpdate`, `QUESTION_CHOICES`, the reply-set special case, the
   `resolve_permission` refusal, `answerQuestion` + RPC route, the push branch
   and the watch entry deleted. `toPermissionRequestUpdate` advertises
   `replyOf(req)` (the request's bound/words, else 2000 + `REPLY_COPY`, clamped
   to 4000); `resolvePermission` refuses a `message` longer than the ask's own
   `reply.maxChars` (InvalidParams, still pending).
5. Client: the router's question branches and the `send.question` flag gone;
   `normalizeQuestionAnswer` → `normalizeAskReply` (cap 4000);
   `RemoteClient.sendAnswer` sends only `resolve_permission`; the words rule is
   the generic one; `remote-session`/`session-reducer`/`mapping` cases gone.
6. Surfaces: CLI `log-events` case, TUI `questionChoices`, phone sheet's
   question set, `notification-action`'s refusal (OD4), `push-render`'s
   question category branch — all gone.

**Drift from the Implementation (and why):**
- *Question wording on a local request.* Core's `PermissionRequest.reply` gains
  optional `placeholder`/`send` (laptop-internal, never on the wire as such);
  the agent sets them from `QUESTION_REPLY_COPY`, the daemon's `replyOf`
  advertises them, and the phone sheet's local `viewOf` draws them. Needed so
  «Your answer»/«Send answer» (Q2) survive without a per-kind rule; the plan
  said "from the request's `reply` copy" without naming the field.
- *Push preview.* The generic push branch now sends the explanation's first
  non-blank line, flattened (`oneLine`), as the deleted question branch did. A
  question's text may span lines and the wire's `line()` refuses a newline:
  passing it whole drops the push (mutation-checked below).
- *Phone banner Reply clamp* uses `normalizeAskReply` (the router's clamp), so
  a 4000-bound reply is not cut to 2000 on the lock screen.
- *Failure-mode row "Blank answer"* was wrong in its mechanism (corrected in
  the table above): a blank reaches the asker as "no answer", the same effect
  as Skip (and as before S6); it does not stay pending.
- *Auto-accept mutation.* The plan's single mutation ("answer option
  `role: allow, quick`") does not redden the auto-accept step on its own: the
  stops are independent (no quick allow, `human`, kind `question` in
  `autoApproves`). It is red there only through an unrelated assertion (the
  answer is no longer a reply option). The auto-accept assertion itself was
  proven with the combined mutation below.

**Tests (all green):** new `core/test/ask-question.test.ts`,
`agent/test/remote-question.test.ts`, `daemon/test/generic-ask-questions-journey.test.ts`;
rewritten `daemon/test/question-ask.test.ts` (15: ordinary ask shape, answer
by `resolve_permission`, skip, words-with-Skip / 4001 / blank → InvalidParams
and still pending, a refusal's own 2000 bound, `answer_question` →
MethodNotFound, workflow, replay, background + withdraw, blocking fallback on
raise/detach/nobody, auto-accept ON, external caller); updated
`permission-map-workflow`, `push-notifier`, `mapping`, `device-accept-web`,
`web-allowlist` (comment), protocol `forward-compat`/`json-schema`/`permission-reply`,
client `permission-router(-generic)`/`question-map`, TUI `permission-question(-app)`,
phone `notification-action`/`permission-sheet-question`/`ask-card`/`push-render`.
Narrow run: 2224 pass across the touched/covering files; the only failures are
two client files that import `apps/mobile/src` (`Cannot find module
'@tentacle/core'`) — env, see below.

**Mutations (each run, then reverted; tree re-verified green):**
| Mutation | Red |
|---|---|
| drop `[REMOTE_QUESTION_TOOL, "question"]` from `KINDS` | journey (laptop floor `Expected "question", Received undefined`); question-ask caller test (`Received "tool"`) |
| answer option `role: "allow", quick: true` | journey (options shape); question-ask 7 tests |
| that + `autoApproves` lets `question` through | question-ask «serve auto-accept ON»: `autoAnswer` `Received "autoAccept"` |
| `askRemoteQuestion` gated on `allowed` again | agent «the words of a reply-role refusal…»; journey (child got `undefined`) |
| daemon per-ask bound check loosened by +4000 | question-ask «an ordinary refusal's reply keeps its own 2000 bound» |
| `normalizeAskReply` capped at 2000 | router-generic «the clamp is the ask's own bound up to 4000» |
| push preview = whole explanation | push-notifier question push test (nothing delivered) |

**Unverified here (one line each):**
- Phone and web unit tests (`apps/mobile/test/*`, `apps/web/test/*`) cannot run
  in this worktree (no `apps/mobile/node_modules`: `Cannot find module
  '@tentacle/core'`); edited statically — the gate's run verifies them.
- `tsc -p apps/mobile` likewise needs those deps; root `tsc --noEmit` shows no
  new error (the remaining ones are pre-existing env ones in untouched files).
- Live use on the real target (phone answering a real remote agent's question)
  not reached by the agent: the task stays `execution` until the owner does it.
- Mobile simulator e2e not run (no flow covers a remote question; the change is
  covered by the journey test).

## Review

*— claude-opus-5-5, 2026-12-18* (fresh context; same model family as the plan's author, different from the executor (deepseek) — shared blind spots with the plan are possible)

**Verdict: APPROVE-WITH-NITS.** There are no HIGH or MEDIUM findings.

**Gate.** `bun run lint`: clean (3801 files). `bun run typecheck`: clean, including `apps/mobile`. The touched test files: 1018 pass, 0 fail (102 files, including `apps/mobile/test/*`, which do run here). Full `bun run test` was run three times: 28 403–28 413 pass, 24 skip, and 12 / 2 / 4 fails. Every failure was in `packages/providers` (OpenAI stream and connection-resilience tests), and the set of failures changed from run to run. This branch does not touch `packages/providers`, and `bun test packages/providers` alone gives 345 pass, 0 fail. So these are parallel-load flakes outside this diff. I did not re-check them on `main`.

**Mobile e2e.** `scripts/e2e-gate.sh <sim> --only 10-background-ask` → `GATE PASS — 1 passed, 0 failed` (run 1797573440105). This is a regression check of the generic ask sheet (`permission-sheet.ts` `viewOf`). No flow covers a remote question, so there is no red run on `main` to compare against; the journey test covers that path.

**Mutations** (each reverted; `git status` clean afterwards):
| Mutation | Result |
|---|---|
| `KINDS` entry renamed | red: 6 tests (core, daemon caller test, journey, router, RemoteClient) |
| daemon per-ask bound → flat 4000 | red: «an ordinary refusal's reply keeps its own 2000 bound» |
| `askRemoteQuestion` gated on `allowed` | red: agent «the words of a reply-role refusal…» |
| answer option `allow`+`quick` alone | red, but NOT because of auto-accept: the `autoAnswer`/`resolved` assertions still pass (kind `question` still blocks auto-accept), and the test fails only on `message`-with-non-reply → InvalidParams |
| that, plus `autoApproves` letting `question` through | red on the right assertion: `autoAnswer` `Received "autoAccept"` (matches Execution's table) |

**Attacks tried:**
1. *External A2A/MCP caller* (`askOf` now sees questions): `kindOfTool("a2a_question")` → `question` → owner-only. `a2a/executor.ts:397` and `mcp/tools.ts:946` filter with `callerMayAnswer`. Holds.
2. *Auto-accept* (daemon `autoAnswers`, router floor, phone): there is no allow option, and `human` is true. Both stops hold on their own (shown by the mutations above).
3. *Wire bound*: `AskReplyTextSchema` caps every reply at 4000, and `resolvePermission` (`hosted-session.ts:2471`) caps each ask at its advertised `reply.maxChars`. An ordinary refusal stays at 2000.
4. *Other paths to the same state*: the background child path (`awaitBackgroundDecision`) runs `invalidAskOptions`, the resumability rule still excludes `question` (`:2014`), ACP draws only Skip (`editorOptions`), and the web declares no `permission_request` and resolves the kind via `kindOfTool`. No `question_request` / `answer_question` / `PushAsk.question` is left in any source file.
5. *TUI Enter-to-answer*: the preselect is the reply option when there is no allow (`ask-menu.ts:238-243`), so Enter still opens the answer field. Enter does not Skip.
6. *Privacy scan* of the added lines (paths, user name, IPs, key files): nothing; «MacBook» is a generic test label.

**Findings (LOW / nit; the executor may take them, none blocks):**
1. `packages/core/src/permission.ts:323-328`: the `PermissionResponse.message` doc still says a question's answer comes «with `allowed: true`». This contradicts OD2.
2. `packages/daemon/test/question-ask.test.ts:401-402`: the comment says the allow/quick mutation turns the test red because auto-accept answers. In fact it goes red only on the message-with-allow InvalidParams. The assertions are non-vacuous only once `autoApproves` is also broken. Fix the comment.
3. An external caller's «waiting for the owner's approval: <title>» status (`a2a/mapping.ts:206`, `mcp/tools.ts:952`) now includes a question's title («<agent> asks»), which it never saw before. Only the title shows, not the question's text. Acceptable, but this is undocumented drift.
4. `harness/permissions.ts:268`: `REMOTE_QUESTION_ANSWER_CHARS` duplicates `MAX_ASK_REPLY_CHARS`.

**What holds.** Every §7 rule this diff touches holds: the single broker (one send path, `answer_question` gone), the laptop floor (kind from the tool name), the blocking-update fallback (one class), and pod not trusted (nothing new is pushed from the laptop to a pod). The protocol break goes through a `protocol.d/` note with no `PROTOCOL_VERSION` edit. The journey test exists and goes red under the mutations. A changelog fragment exists.

**Executor behaviour.** The diff follows the plan in order. It is honest about what was not verified. Its mutation table matches what I reproduced. **Open:** live use on the owner's phone is not recorded, so the task stays in `execution` until the owner does it (AGENTS §10).
