# fix/guard-unavailable-notice — Say why «auto-accept guarded» cannot use the decision model, and a guide page for it

> **Status:** execution
> **Branch:** `fix/guard-unavailable-notice`
> **Size:** M · **Blast:** cross-module (core guard result + providers adapter error + config notice + cli wiring; no protocol, no persisted format, no §7 invariant touched) · **Suited:** a strong or mid model executes; standard in-context Review plus one fresh-context pass on «fail-closed unchanged»
> **Changelog:** `changelog.d/guard-unavailable-notice.fixed.md`

## Context

*— claude-sonnet-5-5, 2026-12-24 (Decision 2 added the same day)*

OWNER 2026-12-24 asked for two things.

**(1) The person must see WHY the guard cannot be used, once and plainly.** Today a `guarded` session whose guard fails simply asks the person every time, and nothing says why. Live use (`docs/feat/decision-guard.md`, «T1 and live use», 2026-12-24) hit exactly this: with `decision.model` unset the adapter sends `"model":"default"`, the endpoint answers `404 {"detail":"model not found"}` for every call, and the TUI only ever showed the generic per-ask line. Follow-up there: «With it unset, the guard silently always asks».

Where the guard marks itself unavailable today (verified):

| Case | Where | What the person sees now |
| --- | --- | --- |
| Config refused: `apiKey` beside `apiKeyCommand`, `guard.allowAt` out of 0.8–1 (and, until this task, a key over plain `http` to a non-local host — see Decision 2) | `config/src/decision-config.ts:93-116` (`planDecision`, `unavailable: "invalid"`) | one startup line, `refusedKeyNotice` (`config/src/own-config.ts:62`) via `configNotices` (`cli/src/config-notices.ts:182`, TUI at `cli/src/main.ts:2462`, serve log at `main.ts:2215`). **Its wording is wrong for these**: it always says «counts only in your own config, and <file> may not be yours», even when the cause is plain http or a bad `allowAt`; and it says nothing about what to fix. |
| Foreign config file (inside a project, not the person's own) | `decision-config.ts:76-81` (`unavailable: "foreign"`), `config/src/load.ts:1335-1346` | same startup line (that wording is right here) + status bar `… · guardrail unavailable (config not your own)` (`tui/src/guard-note.ts:21-26`) |
| `decision.apiKeyCommand` failed or printed nothing | `config/src/load.ts:1359-1366` (`decisionUnavailable = "invalid"`, pushes a refused key) | the same wrong-worded startup line |
| `decision.url` unset while another `decision.*`/`guard.*` key is set | `decision-config.ts:117-119` returns `unavailable: "invalid"` only if something was refused, else no `config`, no `unavailable` | nothing at all: `laptopGuard` (`cli/src/laptop-guard.ts:27-32`) says `"unavailable"`, the status bar says «guardrail unavailable», no reason |
| Endpoint fails at run time: unreachable, HTTP 404/401/5xx, timeout, unreadable answer | `core/src/guard.ts:226-230` (`guardAuto` catch → `block`, cause `unavailable`/`malformed`/`timeout`), `providers/src/decision-http.ts:95-111` (`DecisionError("unavailable", "decision endpoint HTTP 404")` — the message and status are **dropped** by `guardAuto`) | per ask only, one generic row: «Guardrail: the guard could not be reached» (`core/src/guard.ts:92-100` `REASONS`, drawn by `guardNoteLine`, `tui/src/guard-note.ts:11-17`); nothing names the status, `decision.model`, the key or the timeout |
| No guard object at all (`state` ≠ ok) | `core/src/guard-settle.ts:40-42` → `person`, reason `GUARD_UNAVAILABLE` | status bar words only |

How a refused decision key is surfaced now: exactly the `refusedConfigKeys` → `refusedKeyNotice` row above; that is the seam to reuse. The live seam for a notice that arises after start is `NoticeHub.notify` (`cli/src/notice-hub.ts:12`, `sessions.notices` in `cli/src/tui-sessions.ts:104`, TUI side `NoticeFeed.onNotice`, `tui/src/app-types.ts:597-602`), already used for out-of-band warnings (`main.ts:3422`, `3571`).

**(2) A user guide page** `docs/guide/guard.md`: nothing in `docs/guide/` explains the mode today (the config table in `configuration.md:49-62` is generated, one line per key).

**Decision 2 (OWNER 2026-12-24): plain `http` with a key is accepted to any host, as for the conversational providers.** Today `planDecision` refuses `decision.url` when a key is set and the url is `http:` to a non-loopback host (`cleartextRemote`, `config/src/decision-config.ts:59-70`, refusal at `:94-99`; added by decision-guard review F6, `ef5a0f907`, `docs/feat/decision-guard.md:1234`; pinned by `config/test/decision-config.test.ts:58`). Providers have no such rule: `OpenAIProvider` sends `Authorization: Bearer <apiKey>` to whatever `baseURL` the person set (`providers/src/openai-provider.ts:345`, `:408`, `:503`; `list-models.ts:269`), `baseURL` is only `z.string().url()` (`config/src/schema.ts:61`, `:426`), and the shipped example is `http://localhost:8080/v1`. Reasoning to keep: (a) *confidentiality*: the decision key is exactly as exposed as a provider key, and is often the same key — refusing it on the decision endpoint protects nothing the person has not already accepted for the model; (b) *integrity, stated honestly (Plan revision 1, finding 3)*: «whoever forges the decision replies could already forge the model's» is true only when the provider is plain http too; with an https provider and an http guard it is false. What holds is the floor: a `guarded` session is never worse than `on` (a forged «allow» lets through only what `on` would have let through; a block or any failure means being asked). The cost is real and said plainly: a network attacker on the path to the guard can silently turn `guarded` into plain `on`. The owner accepts it; the guide says it that way. The refusal therefore costs a working setup (an engine on the home network, plain http) and buys protection only against that downgrade. What stays: `redirect: "error"` (`providers/src/decision-http.ts:91`, a redirect would carry the key to a host the person never named — a different threat from the transport), `apiKey` beside `apiKeyCommand`, `allowAt` bounds, the own-config-only rule. https or an SSH tunnel is a recommendation in the guide, not a gate.

Constraints: fail-closed stays exactly as is (every failure → the person is asked; this task only adds words). No server address, user or key path in any tracked file (the guide uses placeholders). Another code task (`feat/protocol-n-minus-1`) runs in parallel: stay out of protocol, connection and RemoteClient codec files.

**Repro:** (not run yet — the executor runs these before any edit, `docs/EXECUTOR-BRIEF.md`.)
1. Config with `decision.url` of a local fake server answering `404`, `decision.model` unset; Shift+Tab to `guarded`; trigger a tool ask. Observed (live use, 2026-12-24): the ask appears with «Guardrail: the guard could not be reached»; no other line, now or at start.
2. Config with `decision.url: "http://203.0.113.5:8080/..."` and `decision.apiKey` set. Observed: startup line «⚠ decision.url is ignored: it counts only in your own config, and <file> may not be yours (a key goes only over https (or to this computer))» — blames the file, and the combination is refused. Expected after this task: no refusal, the guard runs. (Use `apiKey` beside `apiKeyCommand` for the wrong-wording repro of the remaining refusals.)
3. Config with only `decision.model` set. Observed: no line anywhere; status bar «guardrail unavailable».

## Implementation

*— claude-sonnet-5-5, 2026-12-24 (Decision 2 added the same day)*

### Load-bearing assumption

The guard's failure detail can be captured **without changing the fail-closed path or the wire**: `guardAuto` is the single place every check ends (`core/src/guard.ts:226-230`), `GuardResult` is a core-local type, and what reaches the wire/log is built field by field in `guardEntryOf` (`core/src/guard-settle.ts:87-103`, no spread). So an extra optional field on `GuardResult` (and on `DecisionError`) never leaves the process. To prove first (cheap): `rg -n "GuardResult" packages/protocol` is empty and `guardEntryOf`'s output keys are pinned by an existing test.

### Preconditions

- `laptopGuard` is the one place the laptop builds its guard from config (`cli/src/laptop-guard.ts:22-47`), used by the TUI (`main.ts:3684`), worker (`worker.ts:251`), relay (`relay.ts:372`), pod `run` (`main.ts:2477`), serve (`serve.ts:1110`): one hook there covers every laptop decider.
- `createDecisionHttpClient` never puts the key or URL in an error (`decision-http.ts:11`); the new fields keep that: status code and a fixed kind only.
- `NoticeHub` buffers before the TUI subscribes (`notice-hub.ts:18-22`), so a notice raised by an early check is not lost.
- Single broker, session persistence ownership, pod trust: untouched (no new broker, no new log entry, nothing sent to a pod).

### Design

**A. Say what failed, at the source (no new protocol).**
1. `core/src/guard.ts`: `DecisionError` gets optional `status?: number` (the HTTP status); `GuardResult` gets optional `detail?: { status?: number }`, filled by `guardAuto`'s catch from the error. `guardEntryOf` is unchanged (the log entry does not carry it — no persisted-format change).
2. `providers/src/decision-http.ts`: pass `status` into `DecisionError` on `!response.ok`; a thrown `fetch` stays «unreachable» (no status).
3. New pure module `cli/src/guard-failure.ts` (logic out of components, §7): `describeGuardFailure(result, config) → Notice | undefined`, where `config` is only what the person set (`decision.model` set or not, `timeoutMs`). The words (headline + `detail` under `⎿`, the Notice shape of `core/src/notice.ts:10`), each ending with what to fix:
   - `404` and `decision.model` unset → «The guardrail cannot run: the decision endpoint answered 404 (model not found)» / «decision.model is not set, so tentacle sent "default". Set decision.model to the decision model your endpoint serves.»
   - `404`, model set → same headline / «the endpoint does not serve the model you set in decision.model, or decision.url points at the wrong route. Check both.»
   - `401`/`403` → «the endpoint refused the key» / «check decision.apiKeyCommand (or decision.apiKey) and that the key is for this endpoint».
   - other status → «the endpoint answered HTTP <n>» / «it may be down or overloaded; you are asked until it answers».
   - unreachable → «the decision endpoint could not be reached» / «check decision.url, that the engine is up, and the tunnel or network between here and it».
   - `timeout` → «the decision endpoint did not answer within <timeoutMs> ms» / «raise decision.timeoutMs, or check the engine's load».
   - `malformed` → «the decision endpoint's answer could not be read» / «decision.url may not be a decision endpoint (it must answer the choice shape), or decision.model is not a decision model».
   - `model`/`low-confidence`/`aborted`/`too-large` → `undefined` (these are verdicts or a cancel, not unavailability; the per-ask line already covers them).
4. Once and plainly: a small pure `createFailureNotifier(notify)` in the same module keeps the last signature (`cause + status`). Same signature → silent; a different one → one notice; a successful check (verdict from the model, cause `model`/`low-confidence`) resets it, so a fix then a new break says it again. «Once» means once per distinct failure per process, never once per ask.
5. `laptopGuard(config, fetchImpl, onFailure?)` wraps `createGuard`'s `check`: after the result, calls `onFailure(result)` (fire-and-forget; it can never change the result). `main.ts` (TUI) passes `(r) => notifier(r)` over `sessions.notices.notify`; `serve.ts` passes a logger to `daemon.log` (`asLogEvent`, as `main.ts:2215` does); worker and relay are covered too — see Plan revision 1, item 2 (the first draft said «pass nothing»: wrong). No new seam: `NoticeHub` + the existing `Notice`.

**B. Say why the config itself was refused, and what to fix (reuse `refusedKeyNotice`).**
1. See «Plan revision 1» below for the final shape of this part (kinds, one line per cause, consequence, generic comment).
2. **Remove the cleartext refusal (Decision 2):** delete the `hasKey && cleartextRemote(...)` block (`decision-config.ts:92-99`), the exported `cleartextRemote` (`:59-70`; `rg` shows no other user) and its test (`config/test/decision-config.test.ts:58` — replaced by a test that a key over `http:` to a non-loopback host now yields a `config`, no refusal, no `unavailable`, and that `redirect: "error"` still holds in the decision-http test). Update the `decision.url` card text in `config/src/key-docs.ts:2574` (drop «it must be `https:` unless … refused (no guard)»; say plain `http:` works and https or a tunnel is advised off the home network) and the header comment of `decision-config.ts` if it names the rule. `planDecision` / `load.ts` fill `kind: "invalid"` and a `fix` for each refusal: `apiKey` beside `apiKeyCommand` → «set only one»; `allowAt` → «use a value from 0.8 to 1»; key command failed → «run the command by hand: it must print the key and exit 0».
3. New refusal in `planDecision`: any `decision.*`/`guard.*` key set but `decision.url` unset and nothing else refused → `{path:"decision.url", kind:"invalid", reason:"not set", fix:"set decision.url to your decision endpoint, or remove the decision and guard blocks"}` and `unavailable: "invalid"`. (Today this case has no line at all.) Never raised when no `decision.*`/`guard.*` key is set (`decisionKeysSet`), so someone who never opted in sees nothing.
4. Foreign: see Plan revision 1, item 1 (its wording was NOT right). Status-bar suffix `(config not your own)` stays; the guide explains it (part C).

**C. The guide `docs/guide/guard.md`, «Auto-accept guarded»** (written at Execution; English, generic placeholders only — `https://decide.example.com/…`, `pass show tentacle/decision-key`, never the real host, user or key path). Sections:
1. What it does: with Shift+Tab the mode cycles off → on → guarded; `guarded` puts every ask that auto-accept would answer to a small decision model first, which may only let it through when it clearly follows from what you asked; otherwise you get the ordinary ask plus one «Guardrail: <reason>» line.
2. What it does not do: it never approves anything that asks today, never denies (a block is just the ask you would have had), is not a sandbox and does not replace reading what you approve; a down, slow or unsure guard means you are asked.
3. The config block (`decision.url`, `decision.apiKeyCommand`, `decision.model`, `decision.timeoutMs`, `guard.allowAt`, `guard.maxConcurrent`) as one generic example, with the defaults (2000 ms, 0.9, 4) and that `decision.model` should be set: with it unset tentacle sends `"default"` and many endpoints answer 404.
4. Only your own config file counts, and why: a repository (or a file you did not write) could otherwise point the guard at a server that always says «allow»; so the keys are read only from the config file in your own config folder, have no environment override and no `${NAME}` substitution, and a file that sits inside a project is ignored with a notice.
5. Plain `http` works, with a key, to any host — as for your model providers. Say plainly: the key and every question (your request, the action) cross the network readable, and **someone who can alter the traffic to the guard can silently turn `guarded` into plain `on`** (forged «allow» answers); `guarded` is never worse than `on`, but you lose the guard without being told. On a home network you trust that is your call; off it use `https` or an SSH tunnel (`ssh -N -L <port>:<engine>:<port> <host>`, then `decision.url` is `http://127.0.0.1:<port>/…`). Optional: `HTTP_PROXY` applies as for providers.
6. Reaching the mode: Shift+Tab; the mode is offered only when a guard can run (and a `serve` daemon guards its own sessions with its own config).
7. What you see: when it blocks (the dialog plus «Guardrail: <reason>»); when it is unavailable — the status bar words `auto-accept guarded · guardrail unavailable`, and now a notice saying why with the fix (a table: message → cause → fix, mirroring part A/B texts).
Linked from `README.md` Documentation (new row after «Configuration», `README.md:114`) and from `docs/guide/configuration.md` (one sentence above the generated table, outside the `config-keys` markers so `bun run docs:config` does not erase it). Optionally `config/src/key-docs.ts`: `decision.model`'s card/row says «set it: unset sends "default"»; regenerate with `bun run docs:config`.

**Protocol:** none. Everything rides existing seams (`Notice`, `NoticeHub`, `refusedConfigKeys`, daemon log). Honest limit: a client attached to a `serve` over `connect` (or a phone) still sees only the per-ask line for a run-time failure — the daemon's notice goes to its log. A daemon → client notice would need a new `session/update` (display class, free to add, `UPDATE_CLASS`) — deliberately left (Notes/debt), because the owner's case is the laptop TUI.

### Files

Dependency order:
0. (Decision 2) `packages/config/src/decision-config.ts` (remove `cleartextRemote` and its refusal), `packages/config/test/decision-config.test.ts`, `packages/config/src/key-docs.ts:2574` + `bun run docs:config`.
1. `packages/core/src/guard.ts` — `DecisionError.status`, `GuardResult.detail`, `guardAuto` catch.
2. `packages/providers/src/decision-http.ts` — status on the error; drop the stale «UNVERIFIED» header line (T1 passed, 2026-12-24; the doc follow-up asks for it).
3. `packages/config/src/own-config.ts`, `decision-config.ts`, `load.ts` — kind/fix, the new `decision.url` unset refusal.
4. `packages/cli/src/guard-failure.ts` (new, pure), `laptop-guard.ts` (hook), `main.ts` (pass the notifier), `serve.ts` (log).
5. `docs/guide/guard.md` (new), `README.md`, `docs/guide/configuration.md`, optional `packages/config/src/key-docs.ts` + generated table.
6. `changelog.d/guard-unavailable-notice.fixed.md`: «**Auto-accept guarded says why it cannot run.** When the decision model cannot be used (the endpoint answered 404 because `decision.model` is unset or wrong, is unreachable, timed out, refused the key, or your config was refused), tentacle now says so once, with what to fix, instead of silently asking every time. New guide: docs/guide/guard.md.»
No `tui` component change (the notice renders as any system line); no `protocol`, `client`, `transport`, `daemon` file.

### Failure modes

- **Check fails on every ask** (the 404 case): the notifier dedups on the signature → one notice, then the per-ask line as today. Converges: first success resets it.
- **Failure flips between causes** (timeout, then 404): one notice per change, at most a handful; bounded by the number of distinct signatures, not asks.
- **maxConcurrent 4 checks fail together**: the notifier is synchronous on one signature → one notice, not four.
- **Notice raised before the TUI mounts** (a check on a seeded `guarded` session): `NoticeHub` buffers it (`notice-hub.ts:18`).
- **The hook throws or is slow**: it is wrapped, never awaited, never changes the result (fail-closed unchanged); a test makes `onFailure` throw and asserts the verdict is still `block`/`person`.
- **Abort by the person** (cause `aborted`) is not a failure: no notice. A timeout of the guard's own budget is (cause `timeout`).
- **Key over plain http**: now accepted; not a failure mode. A notice never prints the key or the URL either way.
- **Key or URL leaking into a notice**: the text uses only `status`, the cause, `decision.model` (the person's own word) and `timeoutMs`; a test pins that the URL and a key given to the fake are absent from every produced string.
- **Foreign/pod**: `podDaemon` returns early (`load.ts:1342`), no decision keys read, no new refusal; a foreign file keeps its existing wording.
- **Version skew / old peers**: no wire change → none.
- **A `connect`/phone client**: sees the per-ask line only (see Protocol); stated in the guide.

### Tests

Red before green (§9); fakes: injected `fetch` (`laptopGuard(config, fetchImpl)`, `decision-guard-serve-journey.test.tsx` style), `NoticeHub`.
- `core/test/guard.test.ts`: a client throwing `DecisionError("unavailable", …, status 404)` → result `cause: "unavailable"`, `detail.status 404`, verdict `block` (the fail-closed property unchanged); a timeout → `cause: "timeout"`.
- `providers` decision-http test: a fake answering 404 / 401 → `DecisionError.status`; fetch rejecting → no status; no URL/key in `message`.
- `cli/test/guard-failure.test.ts` (new): the table of cases above → exact notice text (404 with and without `decision.model`, 401, 500, unreachable, timeout, malformed); `model`/`aborted` → `undefined`; notifier: same signature twice → one notice, different → two, success then the same failure → again; URL/key never in the text.
- `config/test` (decision config): each refusal carries `kind: "invalid"` and a `fix`; `decision.model` alone → the `decision.url` refusal; no `decision.*` key → no refusal; a foreign file's output byte-identical to today; `refusedKeyNotice` for the desktop key unchanged (golden).
- `cli/test/laptop-guard`: `onFailure` called once per failed check with the result; throwing hook → the check still returns `block`.
- **Journey (AGENTS §8):** one test in the style of `cli/test/decision-guard-worker-journey.test.tsx`: the person (TUI, Shift+Tab → `guarded`, `decision.model` unset) triggers a tool ask → the fake decision endpoint answers 404 → the TUI frame shows the notice once with «decision.model» in it, the ordinary ask is shown with «Guardrail: …», answering it works; a second ask adds no second notice. Red on current `main` (no notice). Non-vacuity by mutation: remove the notifier's dedup → the second-ask assertion fails; make the hook change the verdict → the fail-closed assertion fails. Cross-cutting rules it crosses: fail-closed fallback, single broker (the ask still goes through the shared broker), auto-accept (the mode stays `guarded`).
- Mutation check on `planDecision`'s new refusal (delete it → the config test fails).

Gate before done: `bun run test`, `typecheck`, `lint` (baseline clean), including `bun run docs:config` leaving no drift.

### Notes / debt (deliberately left)

- `docs/feat/decision-guard.md` F6 row (`:1234`) is history and stays; Execution of this task records that the cleartext half is superseded by the owner's 2026-12-24 decision. The decision-guard §7 text about keys is checked with `rg "https" docs/feat/decision-guard.md` and updated if it states the rule as current.
- Daemon → connected clients/phone notice (a `display` update) — separate task if wanted.
- Making `decision.model` required (a config change) — the notice + guide are the smaller fix; the follow-up in `decision-guard.md` stays open.
- A status-bar reason word for the `invalid` state (today `guardrail unavailable` only); the startup notice names it.

### Plan revision 1

*— claude-sonnet-5-5, 2026-12-24 (closes «Plan review — round 1», `4f152e34a`, REQUEST-CHANGES; one item per finding)*

**1. (blocking) Foreign/invalid decision refusals: one notice, the right consequence.** Verified: `refusedKeyNotice` (`config/src/own-config.ts:62-63`) always ends «One question per app, as by default» (the desktop's consequence), and `planDecision` writes one `RefusedConfigKey` per set key (`setPaths`, `decision-config.ts:44-55`, used at `:78-80`), so a foreign file with 5 keys is 5 lines. Fix:
- `RefusedConfigKey` gets `kind?: "foreign" | "invalid"` (absent = today's desktop shape) and `fix?: string`; its doc comment `own-config.ts:55` («A desktop security key…») becomes generic: «A security-relevant config key that was set and NOT applied, and why (desktop or decision/guard).»
- New pure `decisionRefusalNotice(refused[])` in `config/src/own-config.ts`: **one** line per cause, never per key. Foreign: `⚠ decision.* / guard.* are ignored: they count only in your own config, and <file> may not be yours (<reason>). No guardrail runs: «auto-accept guarded» asks you every time.` Invalid: `⚠ <path> is ignored: <reason>. No guardrail runs: «auto-accept guarded» asks you every time. To fix: <fix>.` (several invalid keys → one line each, they are different causes). `configNotices` (`cli/src/config-notices.ts:182`) calls it for the `kind` entries and leaves the desktop's `refusedKeyNotice` path untouched.
- Tests: foreign file with five keys → exactly one line, no «per app»; each invalid case has «No guardrail runs» and its fix; the desktop line is a byte-identical golden.

**2. (blocking) The worker's and the relay's guard now report.** Verified: the in-process worker builds `laptopGuard(config)` at `cli/src/worker.ts:251` and hands it to the host as `desktopGuard` (`:296`); `guarded` desktop lends are decided in `daemon/src/hosted-session.ts:5467-5477` (`desktopLend`) and `:5477-5500` (`desktopGuard`), not by the TUI requester, so a guard failing only on desktop asks was mute. The relay builds `laptopGuard(config).guard` at `cli/src/relay.ts:372` with no hook; its `notices.onNotice(… log)` (`:393`) only logs what somebody notifies. Fix, one hook, three wirings:
- `laptopGuard(config, fetchImpl, onFailure?)` is the single place (as designed), and every call site passes one: TUI `main.ts:3684` → `sessions.notices.notify`; pod `run`/`attach` `main.ts:2477` → the same hub; **worker** `worker.ts:251` → an `onGuardFailure` option of the worker's host factory, which `main.ts` wires to `sessions.notices.notify` (the worker runs on the laptop's main process: executor first proves this with `rg` on how `main.ts` starts it; if it is a real Worker thread, the failure goes through the worker→main line channel the hop already uses for the worker's own lines, `cli/src/hop-targets.ts:272`, never a raw write); **relay** `relay.ts:372` → `notices.notify` of the hub opened at `:386` (declared before the policy, or the notifier closes over a box set after it), whose existing `onNotice → log` (`:393`) writes the record line; **serve** `serve.ts:1110` → `daemon.log` (`asLogEvent`).
- One notifier per process, shared by these wirings, so the same failure seen by the TUI requester and the desktop path is said once.
- Test: a worker-host journey (style of `cli/test/desktop-guard-worker-journey.test.tsx`): a `guarded` desktop lend, the fake endpoint answering 404 → one notice reaches the hub; relay test: the policy's guard failing → one line in the relay's log. Red on current code (nothing notified).

**3. (nit, done above) Decision 2's reasoning corrected** in Context (integrity paragraph) and in the guide's section 5: with an https provider and an http guard a network attacker can silently turn `guarded` into `on`; the floor is «never worse than `on`», and the guide says it plainly.

**4. (nit) The `invalid` notice says the consequence** (item 1: «No guardrail runs: … asks you every time»), and the `RefusedConfigKey` comment is generic (item 1). The run-time notice (part A) already ends with «you are asked until it answers» / the fix; the executor checks every case's text carries the consequence.


## Execution

*— claude-sonnet-5-5, 2026-12-24*

**Status: execution done, gate green; live use on the owner's endpoint recorded in round 2.**

**Repro, before any edit (2026-12-24, current branch).** (1) `planDecision` with a key over `http://gpu.lan:8080/d` returned a refusal and `unavailable: "invalid"`; (2) a 404 from the endpoint produced only «Guardrail: the guard could not be reached» per ask (no startup or run-time line, `guardAuto` dropped the status); (3) `decision.model` alone produced no line. All three reproduced by the tests below, red first.

**As built, in order** (plain commits, no trailers):
1. **core + providers.** `DecisionError.status`, `GuardResult.detail {status?, queued?}`, filled by `guardAuto` (`core/src/guard.ts`); `decision-http.ts` passes the status (the stale «UNVERIFIED» header is replaced by the T1 note). Red: `core/test/guard.test.ts` (the detail test) and `providers/test/decision-http.test.ts` (status test) failed on the assertion, green after.
2. **config.** `cleartextRemote` and its refusal removed (owner Decision 2); `RefusedConfigKey.kind/fix` and a generic comment; `refusedKeyNotices` (one line per cause, the consequence «No guardrail runs…», the fix) exported and used by `configNotices` (`cli/src/config-notices.ts`); `planDecision` raises `decision.url` «it is not set»; the key command failure carries `kind/fix` (`load.ts`); `key-docs.ts` cards for `decision.url` and `decision.model`. Red: `config/test/decision-config.test.ts` (4 tests), `cli/test/guard-refusal-notice.test.ts` (five foreign keys → one line; the desktop line byte-identical golden).
3. **cli.** New pure `cli/src/guard-failure.ts` (`describeGuardFailure`, `createFailureNotifier`, `failureOf`, `readGuardFailure`, `boxedReport`, `failureWordsOf`); `laptopGuard(config, fetch, report)` calls the report after the result (a throwing report cannot change a verdict: tested). Wiring: TUI (`main.ts`: ONE notifier built before `hopDeps`, passed to the worker runtime, the hop's fresh worker and `laptopGuard`), pod `run`/`attach` (a box set in `runEngineTui`), relay (`relay.ts`, the notice goes to the run's log), serve (`serve.ts`, `onAudit`), worker (`worker.ts` posts only `{type:"guard-failure", cause, status?, queued?}`, `local-runtime.ts` reads it with `readGuardFailure` and calls the main's notifier). Red: `guard-failure.test.ts` (10, against a stub), `laptop-guard-report.test.ts`.
4. **Journey** `cli/test/guard-unavailable-journey.test.tsx` (real TUI over the real worker, fake endpoint answering 404, real `NoticeHub`): A, a `shell` ask — the ask with «Guardrail: the guard could not be reached», the notice once, a second ask adds none; B, a desktop lend decided on the worker thread — the main says it once. Plus `serve-guard-unavailable.test.ts` (the daemon's log, once) and a `relay.test.ts` case (the run's record, once).
5. **Docs.** `docs/guide/guard.md`, links from `README.md` (Documentation) and `docs/guide/configuration.md` (outside the generated markers; `bun run docs:config` reports no drift), `changelog.d/guard-unavailable-notice.fixed.md`.

**Non-vacuity by mutation (all red on the assertion, then reverted):** `laptopGuard` ignoring the report → journey A and B red; notifier dedup removed → journey A red (second ask); worker posting nothing → journey B red; serve without the notifier → serve test red; relay without it → relay test red; `planDecision`'s `decision.url` refusal and the one-line-per-cause rule are pinned by the config and `guard-refusal-notice` tests (red before the change).

**Plan review round 2 — the three binding corrections, applied.** (1) The worker is a real thread: it posts fixed fields and the main builds the text with the SHARED notifier (`worker.ts`, `local-runtime.ts`; hop's fresh worker gets the same report via `HopTargetDeps.guardReport`). (2) `podGuard` is built before the hub: `boxedReport`, set in `runEngineTui`. (3) A saturated limiter is not blamed on the endpoint: see drift 1.

**Drift from the Implementation (and why).**
1. **`queued` is detected by time, not only by «no slot ever».** The plan said `queued` when `acquire` returns undefined. With equal budgets the holder's timer always fires first and frees its slot, so a waiter practically always gets a slot just before its own abort and the «never acquired» branch is hardly reachable. `guardAuto` now sets `detail.queued` when the call timed out AND waiting for the slot took at least half the budget (`core/src/guard.ts`, `queued()`); the notice then names `guard.maxConcurrent` and `decision.timeoutMs`. The unit test uses `maxConcurrent: 1` and a held first call.
2. The relay's report writes the notice's plain text straight to the run's log (`log(noticePlainText(…))`) instead of going through a hub (the relay's hub is created after the policy; same result, simpler).
3. `refusedKeyNotices` is a new exported function (the plan named `decisionRefusalNotice`); the desktop's `refusedKeyNotice` is untouched.
4. Extra files: `scripts/test/posix-only.test.ts` (the new journey's two `posixOnly("bin")` tests must be pinned there, D7); `hop-targets.ts` (the plan listed it only implicitly). No protocol, connection, RemoteClient or codec file was touched; no `protocol.d/` note (nothing on the wire changed: `GuardResult.detail` never reaches `guardEntryOf`).
5. The `decision.model` key card now says to set it; the generated table is unchanged (details are not in it).

**TUI frames for each cause** (captured with `ink-testing-library` through the real `App`, in `.tentacle/tmp/guard-unavailable-notice/frames.txt`, script `frames-test.tsx`; gitignored): 404 with and without `decision.model`, 401, HTTP 503, unreachable, timeout, queued, unreadable answer, and the four startup refusals. The 404 frame as the person sees it:

```
○ Warning · Guardrail unavailable: the decision endpoint answered 404 (model not found)
  ⎿ decision.model is not set, so tentacle sent "default". Set decision.model to the decision model
    your endpoint serves. Until then you are asked every time.
```

and, in journey A, under the ask: `Guardrail: the guard could not be reached`.

**Gate.** After a full `bun install` (the first run was done with the mobile app filtered out and failed only in mobile files, as expected): `bun run typecheck` clean (all six `tsc` projects), `bun run lint` clean (0 errors, 0 warnings), `bun run test` **30440 pass, 29 skip, 0 fail** (the five opt-in skips among them). Narrow files per slice were run first.

**Not verified / limits.** (a) Live use on the owner's real decision endpoint and TUI was not run here (it is not reachable from this agent): the task stays in `execution` until the owner sees the notice once on the real target, e.g. with `decision.model` unset. (b) A `connect` TUI or a phone attached to a `serve` still sees only the per-ask line (daemon → client notice is the deliberate debt in Notes). (c) The detached relay's pod TUIs get their own guard's notices; the relay's line is in its record only. (d) No leftover `bun test` process of mine is running.

### Execution — round 2 (answers «Review», `b6ab9ac0b`)

*— claude-sonnet-5-5, 2026-12-24*

**1. The guide's status-bar sentence (blocking) — fixed.** `docs/guide/guard.md` now separates the two cases as the code does (`guardedState`, `tui/src/guard-note.ts:35-40`; `nextAutoAcceptMode`, `core/src/permission.ts:677-681`): a run-time failure keeps `auto-accept guarded` in the bar (the notice and the per-ask `Guardrail:` line are the signal — the live frame below shows it); a refused config offers no `guarded` (Shift+Tab cycles off ↔ on) and the startup line says why, with `· guardrail unavailable` only on a session that was already guarded. The statuses row now says «another HTTP status (400, 429, 5xx…)»; the notice rule (once per failure kind, re-armed by a working check, so an endpoint that alternates is announced after each success) is written out.

**2. main.ts wiring (blocking) — pinned by `cli/test/guard-main-wiring.test.ts`.** The test drives the REAL `main` on the local TUI path with the `startWorkerRuntime` and `startTui` seams: two failing 404 checks of the guard `main` hands the TUI give ONE notice through the TUI's own notices; the `guardReport` `main` hands the worker runtime is the SAME notifier (its same failure adds nothing, its timeout adds one). The pod block (`boxedReport(podReport)`, the `podReport.current = createFailureNotifier(…)` before `runSessionTui`) and the hop's `guardReport` are grep-guards in the same file, the form this repo already uses for the single broker (`wiring.test.ts`): a behavioural pod test needs a kept index and a fake engine, out of proportion here — stated as a limit. Mutations on `main.ts`, each reverted (`git diff` empty after), all RED: `laptopGuard(config, undefined, guardReport)` → `laptopGuard(config)` (1 fail); `{ voice: say, guardReport }` → `{ voice: say }` (1 fail); `boxedReport(podReport)` → `undefined` (1 fail); `podReport.current = createFailureNotifier(` → `void createFailureNotifier(` (1 fail); the hop's `guardReport,` removed (1 fail). My first draft of the test was vacuous for the first mutation (the worker's report said the 404 itself); the final test subscribes first and counts before the worker speaks.

**3. Nits.** «(model not found)» is gone from the 404 headline (the status is all we know): `answered 404`; the detail for an unset `decision.model` says `"default"`, «a name most endpoints do not serve». Pinned in `guard-failure.test.ts` (the `not.toContain("model not found")` was red first on the wiring test's frame, then green). Guide row and rule: see 1.

**4. Live use on the real endpoint (2026-12-24) — recorded.** Throwaway config dirs `.tentacle/tmp/guard-unavailable-notice/live/cfg-nomodel` and `cfg-model` (gitignored; never the owner's config dir), generated from the owner's `wez` provider: its base address with the decision path appended, plain http, and the SAME `apiKeyCommand` string (the key itself is never copied into any file; the generated configs hold the command and the address, they stay gitignored and are not quoted anywhere). Driver `live/drive.py` (a pty + pyte; runs this worktree's `packages/cli/src/main.ts`), prompt «Run this exact shell command and show me its output: echo guard-live», Shift+Tab twice to `guarded`. The tool's cwd is a scratch folder OUTSIDE the repository: with the config dir inside the project, my own foreign-file rule correctly ignores the keys (the first attempt showed exactly that line, «No guardrail runs…», and is the live proof of the one-line foreign wording).
- **`decision.model` unset** (frames `live/frames-nomodel/005-sent.txt`): the shell ask appeared with `Guardrail: the guard could not be reached`, the bar stayed `auto-accept guarded (+desktop)`, and ONE notice: `Warning · Guardrail unavailable: the decision endpoint answered 404` / `decision.model is not set, so tentacle sent "default", a name most endpoints do not serve. Set decision.model to the decision model your endpoint serves. Until then you are asked every time.` Nothing ran before the person's answer.
- **`decision.model: "wez-decide-latest"`** (frames `live/frames-model/006-sent.txt`): no dialog, no notice, the command ran and the model showed `guard-live`. The session log's `guard` entry: `verdict allow`, `cause model`, `pAllow 0.943`, `latencyMs 47`.

**5. Gate, rerun.** `bun run typecheck` clean (six projects), `bun run lint` clean (3986 files), `bun run test` **30442 pass, 29 skip, 0 fail** (the reviewer's three loopback `ECONNREFUSED` failures, load flakes in files outside this diff, did not recur on this run, so there was nothing to rerun alone). Tracked files hold neither the server address nor a user nor a key path (checked with `git diff` against the branch base). No leftover test or driver process of mine is running; the throwaway cwd was removed.

## Plan review — round 1

*— claude-opus-5-5, 2026-12-24 (contesto fresco; stessa famiglia del planner claude-sonnet-5-5: i punti ciechi condivisi possono sopravvivere)*

**VERDICT: REQUEST-CHANGES** — il piano è solido (fail-closed intatto, nessun filo/formato toccato, seam riusati), ma due premesse sono false e lasciano casi «detti male» o non detti.

**Findings**
1. **(bloccante) Il testo «foreign» NON è giusto.** `refusedKeyNotice` (`config/src/own-config.ts:62-63`) chiude SEMPRE con «One question per app, as by default» — la conseguenza del tasto desktop, falsa per `decision.*`/`guard.*`. E `planDecision` emette una riga per ogni chiave impostata (`decision-config.ts:78-80`, `setPaths`): un file foreign con 5 chiavi = 5 righe, non «una volta». Fix: le chiavi decision (foreign E invalid) hanno la loro coda («no guardrail runs: `guarded` asks you») e una sola riga per causa; la riga desktop resta byte-identica (golden).
2. **(bloccante) Il guard del worker non è coperto.** `worker.ts:251,296` passa `desktopGuard` al `SessionHost`; le ask `desktop_action` in `guarded` sono decise lì (`daemon/src/hosted-session.ts:5467-5477`), non dal requester TUI. «worker passes nothing» ⇒ un guasto visto solo su ask desktop resta muto. Idem relay: `relay.ts:372` senza hook, quindi il suo log (`relay.ts:393` logga i `notices`) non riceve nulla — la frase «the relay already logs notices» non basta. Fix: instradare il notifier (worker → notice del main; relay → `notices.notify`), o dichiararlo limite onesto in Notes + guida.
3. **(nit) Decision 2, ragionamento (b):** «chi forgia le risposte decision forgia già quelle del modello» è falso quando il provider è https (API cloud) e solo il decision è http in LAN. L'argomento che regge è il pavimento: mai peggio di `on` (verificato: un blocco/errore → persona). Ma allora un attaccante di rete riduce `guarded` a `on` in silenzio: la guida (C.5) lo dica così, non solo «readable». Decisione owner accettabile.
4. **(nit)** Il formato `invalid` dica anche la conseguenza (nessun guardrail), non solo `<reason> — <fix>`; il commento di `RefusedConfigKey` («A desktop security key», `own-config.ts:55`) va generalizzato.

**Premesse (vere salvo dove detto):** `guardAuto` catch scarta status (`guard.ts:243-245`) ✓; `DecisionError` senza status (`guard.ts:37-45`) ✓; `model ?? "default"` (`decision-http.ts:41`) ✓; `cleartextRemote` solo in `decision-config.ts` ✓; test F6 a `decision-config.test.ts:58` ✓; `guardEntryOf` campo per campo (`guard-settle.ts:87-103`) ✓; `GuardResult` assente da `protocol` ✓; `NoticeHub` bufferizza (`notice-hub.ts:16-20`) ✓; notice di avvio passati pre-mount (`main.ts:2462`), serve su log (`main.ts:2215`) ✓ — nessuna scrittura raw; laptopGuard «covers every laptop decider» ✗ (finding 2); wording foreign «right» ✗ (finding 1).

**Attacchi tentati:** (a) redirect/http: `redirect: "error"` resta (`decision-http.ts:91`); messaggi d'errore senza URL/chiave; `endpoint` è `sha256(url)` (`decision-http.ts:78`) — nessun altro buco; `HTTP_PROXY` vale come per i provider (menzione opzionale nella guida). (b) indebolimento del guard: l'hook dopo il risultato, mai atteso, test con hook che lancia — regge. (c) fuga di chiave/indirizzo nei notice: solo status/causa/`decision.model`/`timeoutMs` — regge. (d) guida: Shift+Tab offre `guarded` solo con guard (`permission-ui.ts:406`), default 2000/0.9/4 (`guard.ts:82`) — accurati.

Gate non eseguito (revisione del piano, nessun codice).

## Plan review — round 2

*— claude-opus-5-5, 2026-12-24 (contesto fresco; stessa famiglia del planner claude-sonnet-5-5: i punti ciechi condivisi possono sopravvivere)*

**VERDICT: APPROVE** — «Plan revision 1» chiude i quattro finding del round 1; restano tre correzioni vincolanti per l'executor (sotto), meccaniche e già decise qui, da registrare come drift in Execution.

**Round 1 → revision 1:** F1 ✓ (`refusedKeyNotice` chiude sempre con «One question per app», `own-config.ts:62-63`; `setPaths` = una riga per chiave, `decision-config.ts:44-55,78-80`; `decisionRefusalNotice` una riga per causa, riga desktop golden). F2 ✓ nel merito (worker `worker.ts:251,296`, relay `relay.ts:372` senza hook, hub a `:386`, `onNotice → log` a `:393`, tutti veri). F3 ✓ (Context e guida C.5 dicono il downgrade silenzioso `guarded` → `on`). F4 ✓.

**Correzioni vincolanti**
1. **Il worker È un thread `Worker` reale** (`local-runtime.ts:2168`), quindi un'opzione `onGuardFailure` «wired to `sessions.notices.notify`» non attraversa il thread, e il ripiego proposto (il canale `log`, `hop-targets.ts:272`) appiattisce il Notice in una riga `warning(untrustedText(…))` e dà al worker un notifier suo, contraddicendo «one notifier per process». Da fare: il worker posta un oggetto strutturato con i soli campi fissi (`postObject({ type: "guard-failure", cause, status })`, come `mcp-errors`, `worker.ts:511`), `local-runtime.ts:2186-2200` lo riconosce e lo passa a una callback del main, e il main costruisce il testo con `describeGuardFailure` e il notifier CONDIVISO. Nessun testo arriva dal worker. Aggiungere `worker.ts`, `local-runtime.ts` e `relay.ts` ai *Files* (il punto 4 elenca solo `laptop-guard`/`main`/`serve`).
2. **`podGuard` è costruito prima che esista un hub** (`main.ts:2477`, mentre `sessions` arriva per chiamata a `runEngineTui`, `:2481`): serve un box impostato quando la sessione apre (come per il relay), non «the same hub» letteralmente.
3. **Quando il limiter è saturo la causa è `timeout` senza alcuna chiamata all'endpoint** (`guard.ts:231-232`: `acquire` → `undefined` → `cause()`). La riga «did not answer within <timeoutMs> ms / raise decision.timeoutMs» darebbe allora la colpa all'endpoint. Il fix deve nominare anche `guard.maxConcurrent` (oppure distinguere i due casi in `detail`). Va testato.

**Premesse ricontrollate:** il catch di `guardAuto` scarta lo status (`guard.ts:243-245`) ✓; gli errori di `decision-http` non contengono URL o chiave (`decision-http.ts:94-101`) ✓; `redirect: "error"` (`:91`) ✓; la card `decision.url` (`key-docs.ts:2574`) descrive il vecchio rifiuto ✓ (da aggiornare come pianificato); in `load.ts:1355-1366` il guasto di `apiKeyCommand` → `invalid` ✓; `configNotices` mappa tutti i rifiuti con `refusedKeyNotice` (`config-notices.ts:182`) ✓.

**Decisione 2 (http con chiave):** il ragionamento regge. Il pavimento «mai peggio di `on`» è vero: ogni errore o blocco diventa un'ask (catch → `block`). Il costo (un downgrade silenzioso) è detto chiaramente. Sul percorso http non trovo altri buchi: i redirect sono rifiutati; `HTTP_PROXY` vede la chiave esattamente come per i provider; `endpoint` è un hash; nessun log stampa l'URL. Togliere `cleartextRemote` non tocca nessun altro chiamante.

**Attacchi tentati:** (a) indebolimento del guard: l'hook arriva dopo il risultato, non viene atteso e un test lo fa lanciare. Regge. (b) Fughe di chiave o indirizzo: il testo usa solo status, causa, `decision.model` e `timeoutMs`, e il messaggio dal worker deve restare strutturato (correzione 1). Regge. (c) Scritture raw su terminale: i notice di avvio passano prima del mount, a run-time vanno via `NoticeHub`, il serve scrive sul log. Regge. (d) Causa sbagliata per il limiter saturo: trovato (correzione 3). (e) Dedup tra il requester TUI e il path desktop: regge solo con il notifier sul main (correzione 1).

Gate non eseguito (è una revisione del piano, nessun codice).

## Review

*— claude-opus-5-5, 2026-12-24 (fresh context; a different model from the executor, claude-sonnet-5-5, but the same family: shared blind spots possible)*

**Verdict: REQUEST-CHANGES** — the code is right and fail-closed holds; two things must change before merge: the guide states something false about the main case, and the TUI's wiring (the owner's exact case) is pinned by no test.

**Findings**

1. **(blocking, guide) The status bar does not say «guardrail unavailable» for a run-time failure.** `docs/guide/guard.md` «When it is unavailable»: «The status bar says `auto-accept guarded · guardrail unavailable`, and tentacle tells you why». For the 404/timeout/unreachable case the guard object exists (`laptopGuard` state `ok`), so `guardedState` returns `ok` and the bar stays `auto-accept guarded` (`packages/tui/src/guard-note.ts:21-26`, `:35-40`); journey A itself asserts `auto-accept guarded` in that frame. For a config refusal `guarded` is not even offered (`packages/tui/src/App.tsx:512`, `offer: guard !== undefined || hostGuards`), so the suffix appears only on a session that was already `guarded` (resume/seed) or on a foreign file. Fix: say the bar keeps `auto-accept guarded` while the endpoint fails (the notice + the per-ask line are the signal); the `· guardrail unavailable` suffix belongs to the config cases, where Shift+Tab does not offer `guarded` and the startup line says why.
2. **(blocking, test) `main.ts`'s notifier wiring is unpinned.** Mutation M3: `laptopGuard(config, undefined, guardReport)` → `laptopGuard(config)` (`packages/cli/src/main.ts:3705`) and `{ voice: say, guardReport }` → `{ voice: say }` (`:3612`): `bun test packages/cli/test` → **4506 pass, 0 fail**. The journey builds its own `createFailureNotifier` + `laptopGuard(config, undefined, report)` + `startWorkerRuntime(…, { guardReport })` (`guard-unavailable-journey.test.tsx`, `journey()`), i.e. it copies the wiring instead of running it. The owner's case (laptop TUI) can regress silently. Fix: extract the TUI's guard+worker wiring into one function that `main.ts` and the journey both call (or drive the journey through `main`'s seam, as `runEngineTui`'s single-broker test does); show it red under M3. The pod `runEngineTui` box (`main.ts:2486`, `:2503`) has the same gap.
3. (nit) 404 headline says «(model not found)» even when `decision.model` is set and the detail says the route may be wrong (`packages/cli/src/guard-failure.ts:106-112`); the status is all we know — «answered 404» alone is accurate.
4. (nit) The guide's row «HTTP 5xx» — the code says it for any other status (400, 429, …) (`guard-failure.ts:121-126`). «another HTTP status».
5. (nit, design) `ok()` resets on every working check, so an endpoint that alternates timeouts and answers says the timeout again after each success. Documented in the guide («again if it works and then breaks again»); acceptable, but «once» is once per flap.

**Gate (rerun here).** typecheck clean (6 projects), lint clean (3985 files, 0 issues), `bun run test` **30437 pass, 29 skip, 3 fail** — the three are `ECONNREFUSED` to a loopback port in `cli/test/artifacts-durable.test.ts` (T10) and `providers/test/compaction-fact.test.ts` (2), files outside the diff; rerun alone: **16 pass, 0 fail**. Load flake on this machine, not this task; the gate is not green on this run, and should be green once at merge.

**Mutations** (each reverted; `git status` clean after):

| # | Mutation | Result |
| --- | --- | --- |
| M1 | `laptopGuard` drops `report.failed` | journey + laptop-guard-report: 3 fail |
| M2 | the report wrapper turns a failure into `allow` | 4 fail (fail-closed pinned) |
| M3 | `main.ts` TUI wiring removed | **0 fail** (finding 2) |
| M4 | worker posts nothing | journey B fails |
| M5 | `DecisionError` without status | 3 fail (providers + journey) |
| M6 | notifier dedup removed | 3 fail (unit, journey, serve/relay) |
| M7 | `serve.ts` without the notifier | serve test fails |
| M8 | foreign one-line rule off | config/notice tests fail |
| M9 | `decision.url`-unset refusal removed | decision-config fails |

**Premise table.**

| Premise | Verdict |
| --- | --- |
| Symptom: 404 → only the per-ask line, status dropped (`guard.ts` catch, before) | TRUE (main's `guardAuto` ignored `error.status`/message) |
| `GuardResult` never reaches the wire/log: `guardEntryOf` copies field by field (`core/src/guard-settle.ts:87-103`) | TRUE (no spread, no `detail`; nothing in `packages/protocol`) |
| `DecisionError` carries no key/URL (`decision-http.ts`) | TRUE (`decision endpoint HTTP <n>`) |
| Worker is a real thread; text built only on main | TRUE (`worker.ts:254-257` posts fixed fields, `local-runtime.ts` whitelists via `readGuardFailure`) |
| `offer` of `guarded` needs a guard (`App.tsx:512`) | TRUE — and it falsifies the guide sentence (finding 1) |

**Attacks tried.** (a) *Fail-closed*: the wrapper returns `base.check`'s result object unchanged, the report inside `try/catch`, the notifier's sink inside its own `try/catch`; M2 proves a verdict change is caught — holds. (b) *Key/address leak*: the words take only cause, status, `modelSet`, `timeoutMs`; `readGuardFailure` drops any extra field a worker posts; the serve test asserts `127.0.0.1` absent; the foreign line names the config file path (pre-existing, the person's own path) — holds. (c) *Raw terminal writes*: none added (`rg` on `+` lines for `process.stdout/stderr.write|console.` in `src`: empty); TUI → `NoticeHub`, serve → `onAudit`, relay → its record `log`, worker → `postMessage` — holds. (d) *Once across deciders*: one notifier shared by the laptop requester, the worker and a hopped worker (`hop-targets.ts`), journey B shows the worker's failure said once — holds, but only for the copied wiring (finding 2). (e) *Protocol/persistence*: no protocol, transport or client file touched; no `protocol.d/` note needed — holds. (f) *Decision 2*: `cleartextRemote` gone, `redirect: "error"` unchanged — holds.

**Live use.** Not recorded (the owner's endpoint is not reachable by the agent); the task stays in `execution` until the owner sees the notice once on the real TUI, e.g. with `decision.model` unset.

**Executor behaviour.** Careful and honest: the Execution reports its drifts (queued-by-time, relay without hub), the non-reproduced live use and the limits; mutation claims I re-ran hold (M1, M4, M6, M7). The gap: its journey proves the parts, not the wiring the person runs, and the guide's status-bar sentence was not checked against `guardedState`.

## Review — round 2

*— claude-opus-5-5, 2026-12-24 (contesto fresco; stessa famiglia dell'executor claude-sonnet-5-5: i punti ciechi condivisi possono sopravvivere)*

**VERDICT: APPROVE** — i due finding bloccanti del round 1 sono chiusi e verificati; restano due nit non bloccanti.

**Round 1 → round 2**
1. **Guida (F1) ✓.** `docs/guide/guard.md` ora distingue i due casi come il codice: guasto a run-time → la barra resta `auto-accept guarded` (`guardedState` torna `ok` con il guard presente, `tui/src/guard-note.ts:35-40`); config rifiutata → nessun guard, `offer` falso (`tui/src/App.tsx:512`), Shift+Tab `off ↔ on` (`core/src/permission.ts:677-681`), suffisso `· guardrail unavailable` solo su sessione già `guarded`. Vero. Il frame live `frames-nomodel/005-sent.txt` mostra proprio la barra `auto-accept guarded (+desktop)` con il notice e la riga `Guardrail:`.
2. **Wiring di `main.ts` (F2) ✓.** `cli/test/guard-main-wiring.test.ts` fa girare il VERO `main` sul percorso TUI locale (seam `startWorkerRuntime`/`startTui`, un 404 reale da un `Bun.serve` legato e tenuto su `127.0.0.1`). Mutazioni rifatte qui, ognuna ripristinata (`git status` pulito dopo): `laptopGuard(config, undefined, guardReport)` → `laptopGuard(config)` **1 fail**; `{ voice: say, guardReport }` → `{ voice: say }` **1 fail**; pod `podReport.current = createFailureNotifier(` → `void createFailureNotifier(` **1 fail**.
3. **Nit 3/4/5 ✓.** «(model not found)» tolto dal 404 (`guard-failure.ts:105`), con `not.toContain` nel test unitario e nel test di wiring; riga «another HTTP status (400, 429, 5xx…)»; la regola «una volta per tipo, riarmata da un check riuscito» scritta per esteso.
4. **Live use ✓.** Frame presenti in `.tentacle/tmp/guard-unavailable-notice/live/` (gitignored): senza `decision.model` → un notice `answered 404` + `Guardrail: the guard could not be reached`, niente eseguito prima della risposta; con `decision.model` → nessun dialogo, il comando gira.

**Nit (non bloccanti)**
- N1. Il percorso pod e l'hop sono fissati da un grep-guard testuale (`guard-main-wiring.test.ts:119-131`), non da un test di comportamento: limite dichiarato in Execution, forma già usata nel repo. Accettabile.
- N2. `boxedReport` (`guard-failure.ts:73-78`) non ha alcun test di comportamento: `failed: () => {}` passerebbe tutto il gate. Tre righe banali; un test di due asserzioni basterebbe.

**Gate (rifatto qui).** typecheck pulito, lint pulito (3986 file, 0 problemi), `bun run test` **30442 pass, 29 skip, 0 fail** (30471 test, 2133 file). Nessun fail da rifare da solo.

**Attacchi tentati.** (a) *Fail-closed*: nessuna modifica al wrapper dal round 1; M2 del round 1 resta la prova — regge. (b) *Chiave/indirizzo*: `git diff main...HEAD` non contiene l'indirizzo reale, il path della chiave né l'utente (solo `127.0.0.1`, `localhost`, `gpu.lan`, `203.0.113.5`, `example.com`); i frame live non contengono l'indirizzo; le config live (con indirizzo e comando, mai la chiave) restano gitignored — regge. (c) *http/redirect*: `cleartextRemote` assente da `decision-config.ts`; `redirect: "error"` ancora a `decision-http.ts:92` — regge. (d) *Guida vs codice in `connect`*: `offer` è vero anche con `hostGuards`, ma la frase «Shift+Tab does not offer `guarded`» riguarda una config rifiutata sul laptop, dove un TUI locale non ha guard dell'host — regge. (e) *Port stealing (§9)*: il test lega `127.0.0.1` con `port: 0` e tiene il socket, nessun probe-then-reuse — regge.

**Comportamento dell'executor.** Preciso e onesto: ha riferito che la prima bozza del test di wiring era vacua per M3 e l'ha corretta; ha dichiarato il limite del grep-guard per il pod; il live use è registrato senza copiare la chiave e con il cwd fuori dal repo (e ha registrato come prova la riga foreign vista per errore). Le mutazioni dichiarate, rifatte qui, sono esatte.
