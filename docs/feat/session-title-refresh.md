# feat/session-title-refresh — refresh the generated title once the conversation has a topic

> **Status:** implementation (APPROVED — orchestrator decisions below)
> **Branch:** `feat/session-title-refresh`
> **Size:** S · **Blast:** cross-module · **Suited:** Sonnet executes; standard Review (no §7 invariant touched: no protocol, persisted-format or trust change)
> **Changelog:** `changelog.d/session-title-refresh.changed.md`

Type: feat · Size: S · Blast: cross-module · Suited: Sonnet

## Context

*— claude-opus-5-5, 2026-12-10*

Owner, 2026-12-10 (TODO.md item **feat/session-title-refresh**): the phone's
Session info showed «Saluto iniziale in italiano» for a session that was about
something else. The session title is generated ONCE, from the first exchange
only, so a session that opens with a greeting (or a terse first line) keeps a
title about the greeting forever.

Evidence in the code:
- The model is shown only the first user message and the first reply:
  `titleInput` (`packages/daemon/src/session-title.ts:51-67`), used by
  `titleRequest` (`session-title.ts:86-105`).
- A generation is asked only while the title is `auto`:
  `shouldGenerate` requires `state.source === "auto"` (`session-title.ts:76-78`),
  `kickTitle` sets the wish only for `auto` (`packages/daemon/src/hosted-session.ts:5751-5753`),
  and `applyGenerated` never replaces a `model` title (`session-title.ts:132-134`).
  So once a `model` title exists nothing ever asks again — pinned by the
  existing test D1 ("One call per session",
  `packages/daemon/test/session-titles.test.ts:313-317`).

Constraint (owner): one refresh, cheap (the same title path), persisted like
today's title, never over a title the user set, phone/Mac parity.

**Repro:** a capability that is missing; the repro is new test R1 (below),
which the executor runs RED on current `main` before any edit and pastes here
(expected on main: `title.calls` stays `1` after the third turn, and only one
`session_title` reaches the client).

## Implementation

*— claude-opus-5-5, 2026-12-10*

### Load-bearing assumption

**Laptop and `serve` sessions generate titles through the SAME daemon-side
`HostedSession` code, and a title it sets is persisted and broadcast by one
method, so a refresh added there gets parity and persistence for free.**
- `setTitle` writes the `title` log entry, persists, and emits `session_title`
  to every client (`hosted-session.ts:5902-5916`). The `serve` persister writes
  that log; the laptop persists from its `session/log` reads (AGENTS §7
  Persistence) — the same `title` entry (`packages/protocol/src/session-log.ts:204-205`,
  not critical).
- The laptop's in-process worker is given a title provider
  (`packages/cli/src/local-runtime.ts:1407`); the host passes it into each
  session (`packages/daemon/src/session-host.ts:2214`); `serve` the same
  (`packages/cli/src/serve.ts:1691` for pods via the tunnel).

### Preconditions

- The title call is off the steering window and serialized daemon-wide by the
  `TitleGate`: `kickTitle` only sets a wish and wakes the gate
  (`hosted-session.ts:5751-5756`, called at `:4997`); the gate calls
  `startTitle` → `mayGenerate` → `generateTitle` (`:5764-5769`, `:5781-5789`,
  `:5807`). A turn aborts it; the wish survives (`:5862-5866`). Unchanged.
- A rename aborts the in-flight call and sets `user` (`hosted-session.ts:5935-5937`);
  a late answer is then dropped because the apply function returns the state
  unchanged over `user` (`:5893-5896`). The refresh keeps this exact shape.
- `/clear` resets a non-`user` title to `auto` (`hosted-session.ts:6091-6096`).
- Real user messages are `role: "user"` with no `note`
  (`session-title.ts:52`, `packages/core/src/model.ts:89`). A compaction
  summary is a plain user message (`packages/agent/src/compact.ts:743-746`),
  recognized by `compactionOf` (`packages/core/src/compaction-view.ts:25-34`,
  exported at `packages/core/src/index.ts:18`).
- `session_title` is a display update already drawn by the TUI and phone; a
  second one with `source: "model"` is a plain title change — no protocol change.

### Design

All decisions in the pure module `session-title.ts`; `HostedSession` only wires.

1. **Rule.** At a turn end, when the title is `model` and this session counts
   **≥ 3 real user messages** (`REFRESH_AT_USER_MESSAGES = 3`; real = user, no
   `note`, not `compactionOf`), ask the title model ONCE more with the whole
   (bounded) conversation; the answer replaces the `model` title. Never over a
   `user` title. Never more than once per session lifetime in practice (arming,
   point 3).
2. **Pure API** (new in `session-title.ts`):
   - `realUserMessages(messages)` → the real user texts.
   - `titleJob({ state, messages, failures, inFlight, closed, refreshArmed })`
     → `"first" | "refresh" | null`, replacing `shouldGenerate`'s boolean
     (keep `shouldGenerate` as `titleJob(...) !== null` or update its callers/tests):
     `auto` + an exchange → `"first"`; `model` + `refreshArmed` + ≥ N real user
     messages → `"refresh"`; else `null`. Same `inFlight`/`closed`/failure cap.
   - `refreshInput(messages)` → `{ users: string[]; lastReply: string } | null`:
     the first `REFRESH_MAX_USERS = 6` real user messages, each cut to
     `REFRESH_USER_CHARS = 600`, plus the last non-empty assistant text cut to
     `TITLE_INPUT_CHARS`. Bounded input ≈ 5.6k chars.
   - `refreshRequest(input)` → a `ChatRequest` identical in budget to
     `titleRequest` (`maxTokens: TITLE_MAX_TOKENS`, `reasoning: "off"`,
     `priority: "low"`, `tools: []`), system prompt: name the conversation
     after its MAIN topic, not its opening greeting, 3–6 words, in the user's
     language; content `<user_messages>` (each in `<message>`) +
     `<latest_reply>`.
   - `applyRefreshed(state, text)` → `{ source: "model", text }` over `model`;
     the state unchanged over `user` (and over `auto`, which never reaches it).
3. **Arming (in-incarnation, no on-disk flag).** `HostedSession` holds
   `refreshArmed`, set at construction to `!refreshPast(messages)` where
   `refreshPast` (pure) = ≥ N real user messages OR any `compactionOf` message
   in the history. So a reloaded/resumed session that is already past the point
   (or compacted) never refreshes again on reload; one still below it refreshes
   when it crosses N. `/clear` re-arms (`refreshArmed = true` next to the reset
   at `:6095`). It is disarmed when a refresh SETTLES with a title (applied or
   equal to the current text), and when a FIRST generation runs at ≥ N (point 4).
4. **Late first title.** If the first generation runs when the history already
   has ≥ N real user messages (earlier attempts aborted/failed), it uses
   `refreshInput`/`refreshRequest` and counts as the refresh (disarm). One call,
   not two.
5. **Wiring in `HostedSession`:** `kickTitle` sets the wish when
   `title.source === "auto"` OR the job would be `"refresh"`; `mayGenerate`
   calls `titleJob`; `generateTitle` picks input/request/apply by kind
   (`applyGenerated` for `"first"`, `applyRefreshed` for `"refresh"`); a result
   equal to the current text → no `setTitle` (no churn), still disarms.
   Everything else (gate, clock, give-way, abort, failure report, `setTitle`)
   is the existing path, unchanged.

#### Orchestrator decisions

Delegated by the owner; none weakens an AGENTS §7 trust rule (no new
pod→laptop effect, same title model and tunnel, no protocol/persistence change).

- **OD1 Trigger = 3rd real user message, unconditional** for a `model` title
  (recommended) — over "only when the first message was short/a greeting":
  one predictable rule, also catches topic drift; cost is one low-priority
  64-token call per session that reaches 3 messages.
- **OD2 Arming in memory, derived from the history at load** (recommended) —
  over a persisted `refreshed` flag on the title entry/record/sidecar, which
  would touch the on-disk format and the wire title shape (§7 Persistence +
  Protocol) for a cosmetic once-only guard.
- **OD3 A late first title (≥ N) IS the refresh** — one call, not two.
- **OD4 Failures share the existing counter** (`TITLE_MAX_FAILURES = 2` per
  incarnation): a failed refresh retries at the next turn end, at most the cap.

**Implementation: APPROVED** (orchestrator, per the owner's delegation).

### Files

1. `packages/daemon/src/session-title.ts` — constants, `realUserMessages`,
   `refreshPast`, `titleJob`, `refreshInput`, `refreshRequest`, `applyRefreshed`.
2. `packages/daemon/src/hosted-session.ts` — `refreshArmed` field + init,
   `kickTitle`, `mayGenerate`, `generateTitle` by kind, `/clear` re-arm.
3. `packages/daemon/test/session-title.test.ts`, `packages/daemon/test/session-titles.test.ts` — tests below.
4. `changelog.d/session-title-refresh.changed.md` — one bullet: the session
   title is refreshed once, at the third message, to name the conversation's
   real topic; a title you set is never changed.

No protocol, client, cli, tui or mobile change.

### Failure modes

- **Rename during the refresh call** → `rename` aborts it and sets `user`; a
  late answer goes through `applyRefreshed` → unchanged (same as D4 today).
- **Turn starts during the refresh** → aborted by the slot, wish kept, retried
  at the next quiet moment (existing path); `titleJob` re-checked then.
- **Model error / timeout / unusable reply** → `model` title kept, reported via
  `onTitleError` only, counted; retried at the next turn end up to the cap; then
  the first `model` title stays (honest fallback, never empty).
- **Compaction before the refresh** → history now has a summary; within this
  incarnation the refresh still runs once (input includes the summary text,
  which describes the conversation); on reload `refreshPast` is true → never again.
- **Reload/resume** → armed only if the history is below N and uncompacted:
  no repeated refreshes across restarts or TUI resumes.
- **`/clear`** → title back to `auto` (unless `user`), re-armed: the new chat
  gets its first title and its own refresh.
- **`autoTitle` off / no title model** → no first title, no refresh (wish never set).
- **Multi-session daemon** → the refresh is one more call through the same
  `TitleGate` (one at a time, low priority, gives way to any turn).
- **Version skew** → none: same update kind, same log entry, same record shape.

### Tests

Red on `main` first (§9), then green. Mutation check: drop the `"refresh"`
branch of `titleJob` → R1 fails; drop the `user` guard in `applyRefreshed` → R3 fails.

Pure (`session-title.test.ts`):
- **P1** `titleJob`: `auto`+exchange → `"first"`; `model`+armed+3 real users →
  `"refresh"`; 2 real users / not armed / `user` / in flight / closed / at the
  failure cap → `null`; notes and a compaction summary are not counted.
- **P2** `refreshPast`: below N → false; at N → true; a compaction summary → true.
- **P3** `refreshInput`/`refreshRequest`: all real user texts in order, each cut,
  at most 6, latest reply; budget fields equal `titleRequest`'s.
- **P4** `applyRefreshed`: replaces `model`, never `user`.

Integration (`session-titles.test.ts`, existing `rig`/`TitleModel`/`sink`/`until`):
- **R1** (repro, journey) two attached sinks; prompts «ciao» → reply, then two
  more on a topic; after the 3rd turn end: `title.calls === 2`, the second
  request's content holds all three user texts, both sinks got a second
  `session_title` with the refreshed text and `source: "model"`, `summary().title`
  agrees. A 4th turn → still 2 calls.
- **R2** persistence + no re-refresh: after R1's flow on the `SpyDaemonStore`
  rig, restart (D6 pattern, `session-titles.test.ts:626`) → the decoded record
  has the refreshed title; one more turn on the reloaded session → no title call.
- **R3** a rename while the refresh call hangs (`{ hang: true }`) → the user
  title stays; the refreshed text appears in no update and no record.
- **R4** a refresh failure (`{ throws }`) keeps the first `model` title, is
  reported via `onTitleError`, and is retried once at the next turn end.
- **R5** a late first title: the first title call is aborted by each next
  prompt until the 3rd message (D3 pattern); the call that settles uses the
  refresh input → exactly one successful call, then disarmed (a 4th turn → no call).
- **R6** `/clear` after a refresh → the new chat's first title, then its own
  refresh at its 3rd message.

Journey (AGENTS §8): *the owner chats on the phone (`serve`) starting with a
greeting → after the third message every attached client (phone, TUI) sees the
topic title → the session list and the saved record keep it after a restart.*
R1 + R2 are that journey at the daemon boundary (every client consumes the
existing `session_title` / `session/list`, unchanged). Laptop parity rides on
the same `HostedSession` (load-bearing assumption); R1 also asserts the
session's `session/log` read carries the refreshed `title` entry — what the
laptop persists.

Accepted debt: sessions already past the third message before this ships
(e.g. the owner's «Saluto iniziale in italiano») are not refreshed — `/rename`
fixes them; a persisted flag (OD2's rejected option) would be needed to do it
safely.

## Execution

*— claude-sonnet-5-5, 2026-12-10*

As built, in order:
1. Pure module `session-title.ts`: constants, `realUserMessages`, `refreshPast`, `titleJob`, `refreshInput`, `refreshRequest`, `applyRefreshed` (`shouldGenerate` kept untouched).
2. Tests RED before wiring: R1/R3/R4/R5/R6 failed on assertions/timeouts (5 fail) with the pure module present but `HostedSession` unwired; the pure tests P1–P4 were written after the module (module-first, so not red-first; they are mutation-checked below).
3. `hosted-session.ts`: `refreshArmed` field (init from `refreshPast(session.messages)` after `this.session = session`, re-armed on `/clear`), `kickTitle` wishes on `auto` or a due refresh (`mayRefresh`), `mayGenerate`/`dueTitle` via `titleJob`, `generateTitle` picks input/request by kind, disarms when a refresh settles with a title, skips `setTitle` for an equal refreshed text.
4. Fragment `changelog.d/session-title-refresh.changed.md`.

Drift:
- Pure tests are in a NEW file `packages/daemon/test/session-title-refresh.test.ts` (not appended to `session-title.test.ts`; same content as the plan's P1–P4).
- A late FIRST title (OD3) takes the refresh INPUT but applies with `applyGenerated` (over `auto`), not `applyRefreshed` (which leaves `auto` unchanged). Found by existing test F2 failing; fixed.
- R2 is folded into R1 (record via `store.durable`, then `restore` → no title call on a past-the-point reload). The `session/log` read assertion of the journey is NOT made (the persisted `title` is checked through the store's decoded record instead).

Mutations (run): `titleJob` refresh branch off → R1, R4, R6, P1 fail. `applyRefreshed` without the `user` guard → P4 fails, **R3 still passes**: a rename aborts the call, and `generateTitle` returns on the aborted signal before applying, so the guard is defense in depth that only the pure test pins.

Gate (narrow, as instructed): session-titles + session-title-refresh + session-title + compaction-fact: 58 pass, 0 fail; biome clean on the 4 touched files; tsc on the touched files clean (repo-wide pre-existing errors unrelated). No protocol change. Live use on the phone: not reachable by the agent — task stays in execution for the owner.

## Review

*— claude-opus-5-5, 2026-12-10* (fresh context; same model as the planner, different from the executor — DeepSeek)

**Verdict: APPROVE-WITH-NITS** — no HIGH/MEDIUM finding.

**Gate.** `bun run test`: 26925 pass · 24 skip · 0 fail (1892 files). `bun run lint`: clean.
`bun run typecheck`: clean. Touched files (`session-title-refresh`, `session-titles`,
`session-title`, `clear`): 63 pass.

**Mutations** (each reverted; `git status` clean after):
M1 `titleJob` refresh branch → null: P1, R1, R3, R4, R6 fail · M2 drop `applyRefreshed`
user guard: P4 fails · M3 `refreshArmed = true` at construction: R1 (reload half) fails ·
M4 no disarm on settle: R1, R5 fail · M5 no `/clear` re-arm: R6 fails · M6 late first not
treated as the refresh: R5 fails. All non-vacuous.

**Attacks tried.**
1. `/clear` or rename during the refresh call → `abortTitle` → the aborted branch returns
   before `refreshArmed = false` and before any apply; `applyRefreshed` guards `user` anyway. Holds.
2. Reload/resume (laptop worker rebuilt from disk, `serve` restore) → armed from
   `refreshPast(messages)` at construction; R1's restore half proves no second call. Holds.
3. Laptop parity → the laptop learns the title through the unchanged `setTitle` →
   `log.title` + `session_title`; `RemoteClient.titleRead` takes a changed `model` title. Holds.
4. Failure cap shared (OD4) → a refresh after one failed first title gets one try. As designed.
5. Privacy scan of the diff (IPs, names, key paths): nothing.

**Nits (LOW, not blocking).**
- N1 The failure mode «Compaction before the refresh … input includes the summary text» is
  FALSE: `realUserMessages` excludes `compactionOf` messages, so the refresh input never
  carries the summary, and after an in-incarnation compaction the count restarts from the kept
  user messages (`session-title.ts:99-102`). Harmless; the doc line should say so.
- N2 R1 does not assert the `session/log` read carries the refreshed `title` entry (plan's
  laptop-parity claim); the path is unchanged code, so low risk.
- N3 M2 is caught only by the pure P4: R3's rename aborts the call first, so the integration
  test never reaches `applyRefreshed` over `user`.

**Executor behaviour.** Followed the plan; tests landed in a new
`session-title-refresh.test.ts` instead of `session-title.test.ts` (fine); R2 merged into R1
with a `MemStore` restore instead of the `SpyDaemonStore` rig (equivalent property).
