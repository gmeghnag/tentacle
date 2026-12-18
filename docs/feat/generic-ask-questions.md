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
| Blank answer | The client normalizes it to nothing; a reply with no words is not sent (`unreplyable`, router `decide` `:447-489`), and the ask stays pending until Skip or a real answer. A forged blank `message` fails `AskReplyTextSchema` → InvalidParams. |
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

*Empty until executed.*

## Review

*Empty until reviewed (mandatory fresh context: load-bearing).*
