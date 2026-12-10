# fix/web-asks-wait-phone — a browser attachment must not refuse an ask the phone can answer

> **Status:** implementation (APPROVED — orchestrator, delegated by the owner)
> **Branch:** `fix/web-asks-wait-phone`
> **Size:** S · **Blast:** load-bearing · **Suited:** Opus executes; mandatory fresh-context adversarial Review (touches the blocking-update fallback of AGENTS §7 forward-compat and the web trust rules)
> **Changelog:** `changelog.d/web-asks-wait-phone.fixed.md`

## Context

*— claude-opus-5-5, 2026-12-10*

**Owner bug, 10/12 ~20:40, live.** From web.tentacle.so (assistant daemon on
main `aa8bbd97`) every tool that needs approval failed at once:

```
user: «crea un file python con uno script per controllare il meteo»
→ ✕ Write scripts/meteo.py failed; ✕ Bash (mkdir+cat > …) failed; ✕ Bash ls failed
→ model: «… client does not support permission_request; update tentacle»
user: «riprova» → «Ran 2 tools · 2 errors», same reason. Only read-only tools worked.
```

**Intended behaviour** (`docs/eval/web-client.md:169`, «Approvals: phone
only»): the web client declares no blocking updates, so asks reach it as
DISPLAY («Waiting for approval on your phone»), and the phone approves.

**Root cause (verified, one sentence):** `HostedSession.blockingUnsupported`
(`packages/daemon/src/hosted-session.ts:2076-2087`) refuses a blocking ask
whenever SOME client is attached and none declared the type — and the browser
IS an attachment whose blocking kinds `initialize` stripped on purpose
(`packages/daemon/src/connection.ts:1297-1306`), so a browser alone makes every
ask fail at raise, instead of waiting for the phone the way an ask with nobody
attached does («the owner's exception», `hosted-session.ts:2072-2074`).
web-grant-core wrote this outcome down as intended («the no-client fallback
still fires when only the browser is attached», `docs/feat/web-grant-core.md:173-176`,
`:244`) — it contradicts eval D1, which is the decision the owner approved.
The existing W1 test (`packages/daemon/test/web-autoaccept.test.ts:170-189`)
always keeps the phone attached, so the web-only case was never exercised.

**Repro** (2026-12-10, on this branch = main `ad3cbfc3`): the rig of
`web-autoaccept.test.ts:1-168` copied into
`.tentacle/tmp/web-asks-wait-phone/repro.test.ts` (imports rewritten to the
worktree's `packages/daemon/{src,node_modules}` paths), plus:

```ts
describe("R: web attached, phone NOT attached (owner bug 10/12)", () => {
  test("R1 the ask waits for the phone; the phone attaches, answers, the tool runs", async () => {
    const r = rig([
      [call("c1", "askme"), done],
      [text("end"), done],
    ]);
    const phone = client();
    const { hosted } = r.host.open({ sessionId: "S", create: true }, phone.attachment);
    hosted.detach(phone.attachment);
    const web = await dial(r.host, WEB);
    await web.peer.request("session/prompt", { sessionId: "S", turnId: "t1", content: go });
    await settle(40);
    const results = JSON.stringify(hosted.session.messages).match(/client does not support [a-z_]+/g);
    console.log("running:", hosted.running, "runs:", r.runs, "refusals:", results);
    expect(hosted.running).toBe(true);
    const phone2 = client();
    r.host.open({ sessionId: "S" }, phone2.attachment);
    await until(() => phone2.asks.length === 1);
    hosted.resolvePermission(phone2.asks[0]?.requestId ?? "", "allow_once");
    await until(() => !hosted.running);
    expect(r.runs).toEqual(["askme"]);
  });
});
// R2: identical, but `blockingUnsupported` stubbed to `() => undefined` before the prompt.
```

```
$ bun test .tentacle/tmp/web-asks-wait-phone/repro.test.ts
running: false runs: [] refusals: [ "client does not support permission_request" ]
(fail) R: web attached, phone NOT attached … > R1 …   ← expect(hosted.running).toBe(true), received false
R2 running before phone: true runs: []
R2 runs after phone answer: [ "askme" ]
 1 pass
 1 fail
```

R1 reproduces the owner's exact error. R2 shows that once the refusal is gone
the rest of the path already works: the ask stays pending, a phone attaching
later is offered it, its answer runs the tool. So the fix is the refusal
predicate only.

## Implementation

*— claude-opus-5-5, 2026-12-10* — **APPROVED** (orchestrator, owner-delegated; no §7 trust rule is weakened, see Preconditions 4-6)

### Load-bearing assumption

**Every refusal of a blocking ask for "no client can answer" goes through the
ONE predicate `blockingUnsupported`, and it is the browser's presence in
`this.attachments` that trips it.** Callers: main-agent ask at raise
(`hosted-session.ts:1827-1832`), the same ask again at show time
(`:1879-1884`), a background child's ask (`:2012-2017`), and `recheckAsks` on
every attach/detach (`:2113-2124`). The predicate (`:2076-2087`) returns
`undefined` for `attachments.size === 0` and otherwise needs one attachment
whose `updates` include the type; the browser's `updates` never do
(`connection.ts:1301-1306`). Proven by R1 (refused) vs R2 (predicate stubbed →
the ask waits and is answered).

### Preconditions

1. The attachment is built by `Connection` from the SOCKET principal, never a
   frame field: `deviceId` is already stamped that way
   (`connection.ts:1566-1578`, `:1577`). A `web` principal is fixed at the
   handshake (`web-allowlist.ts:16-22`).
2. A blocking update reaches a client that did not declare it as DISPLAY:
   `frameFor` drops `mandatory` (`packages/daemon/src/mapping.ts:468-482`); the
   web renders it as «Waiting for approval on your phone»
   (`apps/web/src/transcript/Rows.tsx:139`, `apps/web/src/strings.ts:27`).
3. The ask push reaches the phone with a browser attached: ask candidates
   exclude only attached DEVICE ids (`push-rules.ts:261-264`), and a web
   attachment carries no `deviceId` (`connection.ts:1577`); the observer is told
   every `permission_request` (`hosted-session.ts:649-653`, `:3961`). (The
   turn-end / schedule pushes are suppressed by `clients > 0`,
   `push-rules.ts:386`, `:479`, `:541` — unchanged, out of scope.)
4. **The browser still never answers an ask:** `resolve_permission` /
   `answer_question` are not in `WEB_CHAT_METHODS`
   (`web-allowlist.ts:40-47`), enforced daemon-side before dispatch
   (`connection.ts:530-532`).
5. **A web turn is still never auto-answered:** `untrustedTurns` /
   `untrustedChain` (`hosted-session.ts:1126-1140`) feed `autoAnswers`; this
   change does not touch them.
6. A web principal exists only under a live grant issued by a paired device
   (`web-grants.ts:28` `issuerDeviceId`); revoking that device revokes its
   grants (`web-grants.ts:153`). The browser may cancel its turn
   (`Notification.Cancel`, `web-allowlist.ts:112`).
7. The push observer is deliberately NOT an attachment, so it never counts in
   `blockingUnsupported` (`hosted-session.ts:691-699`) — the same reasoning
   now extended to a display-only attachment.

### Design

- **`Attachment` gets one field, `readonly displayOnly?: true`** — "this
  client is never asked: it does not count as an attached client for a
  blocking update". Set by `Connection` exactly when
  `this.principal.kind === "web"` (beside `deviceId`, `connection.ts:1577`).
  Socket principal only, never a frame claim.
- **`blockingUnsupported` counts only the attachments that are not
  `displayOnly`.** No counted attachment → `undefined` (the ask waits for a
  client, exactly as with nobody attached: a cancel settles it, the push tells
  the phone). Counted attachments and none declared the type → refuse, as
  today (an older TUI still gets the honest forward-compat refusal —
  `push-hook.test.ts:375` keeps pinning it). One predicate, so all four
  callers (raise, show, background child, `recheckAsks`) follow; in particular
  a phone that DETACHES (locks) mid-ask while the browser stays attached no
  longer has its ask refused by `recheckAsks`.
- **`askedOn` needs no change** — it already skips an attachment that cannot be
  shown the type (`hosted-session.ts:2096-2107`), so the browser is never
  listed as a device the ask was raised to.
- `initialize`'s blocking-kind strip for web stays (it is what keeps the frame
  display-only and the browser out of `askedOn`); only its comment
  (`connection.ts:1297-1300`) is corrected: «…asks reach it as display, and it
  does not count as a client for the no-client fallback».
- **Why a flag, not "an attachment that declared no blocking kind does not
  count":** that would also silence the forward-compat refusal for a genuinely
  older client (it would then wait forever on a client that cannot show the
  ask). The difference is WHO the client is, which only the principal knows.

#### Orchestrator decisions

- **OD1 — flag on `Attachment` set from the principal (chosen)** vs. inferring
  from `updates` (rejected above) vs. keeping the browser out of
  `this.attachments` entirely (rejected: it then loses replay, `session/list`'s
  `attached`, the idle reaper's view — a second session path, AGENTS §7).
- **OD2 — no new explicit refusal.** "Refuse only when no principal able to
  answer could ever exist": while a browser is attached, its issuing phone
  exists by construction (Precondition 6), and a TUI may attach too; with
  nobody counted the ask waits exactly like the existing unattended case,
  visible on the web as «Waiting for approval on your phone», pushed to the
  phone, cancellable from the browser. A daemon with no paired device has no
  web grant at all, so the case "browser attached, nobody could ever answer"
  cannot arise. No timeout is added (none exists for the unattended case
  either; adding one is a separate decision).
- **OD3 — push unchanged.** The ask push already targets the phone with a
  browser attached (Precondition 3). Whether a browser attachment should
  suppress the turn-end push is a different question, left as debt.

### Files

1. `packages/daemon/src/hosted-session.ts` — `Attachment.displayOnly` (+ doc
   comment, near `deviceId` `:345-361`); `blockingUnsupported` (`:2071-2087`)
   counts non-`displayOnly` attachments; its doc comment and the
   `PushHookEvent`/observer comment (`:691-699`) mention the display-only case.
2. `packages/daemon/src/connection.ts` — set `displayOnly: true` for a `web`
   principal in the attachment (`:1566-1578`); fix the comment at `:1297-1300`.
3. `packages/daemon/test/web-autoaccept.test.ts` (or a new
   `web-asks-wait-phone.test.ts` reusing that rig) — tests below.
4. `packages/daemon/test/push-rules.test.ts` — one case (P1 below).
5. `docs/feat/web-grant-core.md:173-176`, `:244` — correct the two lines that
   state the old outcome (point here).
6. `changelog.d/web-asks-wait-phone.fixed.md` — `- **Approving from the phone
   works when chatting from the browser.** A tool that needs approval in a
   web.tentacle.so session now waits for your phone instead of failing with
   "client does not support permission_request".`

No protocol change (no schema, no update class, no `protocol.d/` note), no
persisted-format change.

### Failure modes

- **Browser only attached, phone backgrounded (the owner's case):** ask waits;
  browser shows the display row; phone pushed after grace; phone opens →
  attach → offered the ask (R2) → answers → tool runs.
- **Phone attached, then locks mid-ask, browser stays:** `recheckAsks` on the
  detach finds no counted attachment → keeps waiting (today: refused).
- **Browser + an OLDER TUI (no `permission_request` declared):** the TUI counts
  → refused with the forward-compat reason, as today. Converges honestly.
- **Browser + phone attached:** phone declared → shown mandatory to the phone,
  display to the browser (unchanged; W1).
- **Browser tries to answer:** `resolve_permission` → `Unauthorized`
  (Precondition 4) — unchanged, re-pinned by a test.
- **Web turn with auto-accept ON:** still never auto-answered (Precondition 5,
  W1) — unchanged.
- **Browser cancels the waiting turn:** `session/cancel` allowed → the ask
  settles `cancelled` (the turn's abort settles it, `hosted-session.ts:1810-1813`).
- **Browser detaches while the ask waits:** it never counted → nothing changes;
  the ask still waits for the phone.
- **Grant revoked / phone revoked:** socket closed → detach → as above; the ask
  waits for a person's client like any unattended ask.
- **A background child of a web turn asks after the turn ended:** same
  predicate (`:2012-2017`) → waits (W6 already pins it is not auto-answered).
- **`question_request` (A2A) from a web turn:** same predicate → waits for the
  phone, same as `permission_request`.

### Tests

Red before green on the property's assertion (AGENTS §9); each names its
mutation. Rig: `web-autoaccept.test.ts` (`rig`, `client`, `dial`, `WEB`).

- **A1 (the owner's bug, RED today):** phone creates then detaches; browser
  dials and prompts; `hosted.running` stays true, `runs` empty, NO
  `client does not support` in the session; a phone attaching later sees
  exactly one ask; its `allow_once` runs the tool. Today: red at
  `running === true` (repro above). Mutation: drop the `displayOnly` skip in
  `blockingUnsupported` → red.
- **A2 (recheck path, RED today):** phone attached at raise, sees the ask,
  detaches with the browser still attached → the ask is NOT settled (no
  `permission_resolved`); a re-attached phone answers it, the tool runs.
  Mutation: as A1.
- **A3 (guard, green both):** browser + an attachment with `updates` lacking
  `permission_request` → refused with the forward-compat reason. Mutation:
  "count only attachments with a declared blocking kind" → green turns red.
- **A4 (guard, green both):** the browser's frame for the pending ask has no
  `mandatory`, and the browser calling `session/resolve_permission` gets
  `Unauthorized`; the ask stays pending.
- **A5 (guard):** the flag comes from the principal: a `device` principal's
  attachment has no `displayOnly` (asks still refuse with a non-declaring
  device client). Mutation: set `displayOnly` for every principal → red.
- **P1 (push, end to end of the rules):** `push-rules.test.ts` — a session
  with `attached = { clients: 1, devices: [] }` (the browser) and an ask past
  grace → one ask push to the registered phone. Plus one `push-hook.test.ts`
  case: browser-only attached → the hook observes the `permission_request`
  with `attached.devices` empty. Mutation: exclude all registered devices when
  `clients > 0` for asks → red.

Narrow runs: `bun test packages/daemon/test/web-autoaccept.test.ts
packages/daemon/test/push-rules.test.ts packages/daemon/test/push-hook.test.ts`;
then `bun run check` against the clean lint baseline.

## Execution

*— claude-opus-5-5, 2026-12-10*

**Load-bearing check re-run first** (`.tentacle/tmp/web-asks-wait-phone/repro.test.ts`,
on `89af8311`): R1 `running: false runs: [] refusals: [ "client does not support permission_request" ]`
→ fail at `expect(hosted.running).toBe(true)`; R2 (predicate stubbed) passes. Holds.

**As built, in plan order:**

1. Tests first (`packages/daemon/test/web-autoaccept.test.ts`, describe "A"): `dial`
   now also records the client's `session/update` frames, takes an optional
   declared `updates` list and returns `hangUp()` (closes the channel). A1–A5 as
   planned, plus two failure-mode tests the plan listed without a test: **A6**
   (browser cancels the waiting turn → ask settled, tool never ran) and **A7**
   (browser hangs up while the ask waits → it still waits, a later phone answers).
   **RED on the buggy code** — A1, A2, A6, A7 fail on the refusal/settle assertion
   (`expect(refusals).toEqual([])` received `["client does not support permission_request"]`;
   A2 `permission_resolved` seen); A3, A4, A5 green (guards).
2. `packages/daemon/src/hosted-session.ts:362-369` — `Attachment.displayOnly?: true`;
   `:2080-2097` `blockingUnsupported` skips `displayOnly` attachments and refuses only
   when a COUNTED attachment exists and none declared the type; comments at `:707-708`.
3. `packages/daemon/src/connection.ts:1579-1582` — `displayOnly: true` iff
   `this.principal.kind === "web"`; comment `:1298-1302` corrected.
4. P1: `push-rules.test.ts` ("only a browser attached … the phone IS pushed the ask")
   and `push-hook.test.ts` ("a browser alone (display-only) …": hook sees the
   `permission_request` with `attached = {clients: 1, devices: []}`, turn still running).
   `push-hook`'s `connect` now takes any `ConnectionPrincipal`. `push-rules.ts` unchanged.
5. `docs/feat/web-grant-core.md` §4 bullet and the failure-mode table row corrected
   (point here). Fragment `changelog.d/web-asks-wait-phone.fixed.md`.

**Mutations** (each reverted; `rg MUTATION packages/daemon/src` clean after):

| Mutation | Red |
|---|---|
| M1 drop `if (attachment.displayOnly) continue` | A1, A2, A6, A7, push-hook browser-alone (5) |
| M2 `displayOnly` for every principal | A5 |
| M3 count only attachments that declared a blocking kind | A3 (and A5) |
| M4 push candidates empty when `clients > 0` | P1 (+3 existing push-rules tests) |

**Narrow runs:** web-autoaccept + push-hook + push-rules + question-ask + web-blob +
device-authority-web + web-grant-rpc + web-allowlist + device-accept-web: 135 pass, 0 fail;
mapping + permission-map-workflow + a2a-http + serve-autoaccept-unattended + watch-hosted +
client remote: 178 pass, 0 fail. `biome check` on the 5 changed TS files: clean (one
formatting fix applied with `--write`). Full gate / typecheck: left to the orchestrator script.

**Drift from Implementation:** none in production code. Tests: A6/A7 added (failure
modes the plan listed); the `dial` helper extended. No protocol / schema / persisted-format change.

## Review

*— claude-opus-5-5, 2026-12-10* (fresh context; SAME model as the planner — shared blind spots possible; executor was DeepSeek)

**Verdict: APPROVE.** No HIGH/MEDIUM findings.

- **Gate (scoped):** `web-autoaccept` + `push-rules` + `push-hook` 75 pass / 0 fail; `bun run lint` clean; `bun run typecheck` clean. Full `bun run test` not re-run here.
- **Mutations (all reverted, `git status` clean):** M1 drop the `displayOnly` skip → A1, A2, A6, A7, hook P1 red; M2 `displayOnly` for every principal → A5 red; M3 count only attachments declaring a blocking kind → A3, A5 red.
- **Premises:** one predicate for all four callers (`hosted-session.ts:1839`, `:1890`, `:2024`, `:2131`) TRUE; flag from the socket principal only (`connection.ts:1582`) TRUE; `resolve_permission` refused for web (A4 exercises it) TRUE.
- **Attacks tried:** (1) a non-declaring device + browser still refuses (A3/A5): holds. (2) The browser hangs up or cancels while waiting (A6/A7): converges. (3) Another refusal path that ignores `displayOnly`: none, since `attachments.size` is used only for counts/reaper/list. (4) Privacy scan of the diff: no IPs, hosts or paths.
- **Debt (not a blocker):** the comment at `hosted-session.ts:700` still says "`attachments.size` drives `blockingUnsupported`" (the parenthetical below it corrects this); the turn-end push is still suppressed while a browser is attached (OD3).
- **Executor:** small, faithful diff; no drift in production code.
