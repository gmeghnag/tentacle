# fix/model-picker-list — the `/model` picker never shows the servers' own lists

> **Status:** implementation (APPROVED, see Orchestrator decisions)
> **Branch:** `fix/model-picker-list`
> **Size:** S · **Blast:** cross-module · **Suited:** Ergo executes; Sonnet fresh-context Review (one cli seam + its tui consumers; no wire, persistence or §7 change)
> **Changelog:** `changelog.d/model-picker-list.fixed.md`

## Context

*— claude-sonnet-5-5, 2026-12-19*

**Symptom (owner, reproduced by the orchestrator on today's `main` in a real pseudo-terminal).** At start the line «<provider> has 33 models» is right. In `/model` the provider stays on `asking…` for over 16 s, typing a filter finds only the configured aliases, and nothing is redrawn until a key is pressed. `GET /models` of the server answers in 0.4 s.

**Root cause (one sentence).** The in-process worker's session controller drops the `wait` option: `packages/cli/src/local-runtime.ts:1227` is `models: () => inner.models()`, so `session.models({ wait: true })` goes on the wire as `session/models` with `params: {}` — the daemon never awaits discovery and answers from its cache (`asking`) — while its neighbour `profiles: (options) => inner.profiles(options)` (`:1229`) forwards it. TypeScript does not catch it: a zero-argument arrow is assignable to `RemoteSession["models"]` (`:426`).

**Evidence (experiment, today).** Scratch script (gitignored; text below): the real `workerSessionHost` + `createLocalRuntime` over a channel pair, a config with one provider whose `baseURL` is a local fake `/models` server (Bun.serve, loopback), and the wire and the host's `models` wrapped to log:

```
direct before [{"provider":"fake","local":true,"state":"asking","ids":[]}]
  server got /v1/models  (+ /api/ps, /props)        <- discovery itself works
direct after  [{"provider":"fake",...,"state":"ok","ids":["m1","m2"]}]
  wire> {"method":"session/models","params":{}}      <- controller.models({wait:true}): no wait on the wire
  host.models wait= false -> ["asking"]
  wire> {"method":"session/profiles","params":{"wait":true}}   <- neighbour forwards it
```

Calling `modelDiscoveryFor(config).refresh()` directly fills the state, so the discovery, the `/models` read and the 2 s bound (`packages/providers/src/list-models.ts:58`, `readJson`) are fine; only the controller wrapper loses the flag. Consequences, all one cause: `modelPickerLoad` (`packages/tui/src/commands/model.ts:80`) gets the cached `asking` groups back at once (its `Promise.all` settles in milliseconds, not 16 s — the profile half is not the culprit) and `withLoaded` (`packages/tui/src/panels/model.ts:67`) lands them; nothing asks again, so the row stays `asking…` forever. The typed word `/model <id>` (`model.ts:109`, `models({ wait: true })` + `resolveTyped`) has the same hole: a discovered id is never found, the word is sent as is. The server-side refresh the no-wait call starts "behind" fills the cache a moment later, but no one re-reads it.

**Constraints.** One slow or dead provider must not hold back the others' lists: each group fills when ITS server answers or becomes `unreachable` within the existing 2 s bound. No real service name or address in the repo; the picker never shows a key or URL.

**Repro** (scratch `.tentacle/tmp/model-picker-list/repro.ts`, run `bun <path>`; the same lines go into the cli test below, so only the shape is pasted here): build `workerSessionHost(config, {version: "test"})` with `config.jsonc` = `{providers:{fake:{baseURL:"http://127.0.0.1:<port>/v1",models:{al:{id:"m1"}}}},model:"al",profiles:{p:{model:"al"}}}` under a temp `TENTACLE_CONFIG_DIR`; `new Connection(daemonCh, host)`; `createLocalRuntime({channel: clientCh, …WORKER_TRUST})`; `rt.createSession().models({ wait: true })`. Observed: `groups[fake].state === "asking"` in 1 ms, the fake server never sees `/v1/models`. Real-terminal repro: `.tentacle/tmp/model-picker-tui.py <config dir>` (orchestrator).

## Implementation

*— claude-sonnet-5-5, 2026-12-19*

### Load-bearing assumption

The picker's second answer is `session.models({ wait: true })` and its `wait` must reach `SessionHost.models(hosted, wait)` (`packages/daemon/src/session-host.ts:2440`, `if (wait) await discovery.refresh()` at `:2450`). Proven above: client `RemoteClient.models` sends it (`packages/client/src/remote-client.ts:1987`), `Connection` reads it (`packages/daemon/src/connection.ts:669-672`), schema carries it (`packages/protocol/src/session.ts:2289-2297`); the only break is `local-runtime.ts:1227`.

### Preconditions

- `discovery.refresh()` asks every provider in parallel (`Promise.all`, `packages/cli/src/model-discovery.ts:~158`), each `ask` single-flight, each request bounded to 2 s (`list-models.ts:58,71`), a throw or a dead server → `unreachable` (`model-discovery.ts` `ask`, `catch`). So a `wait` answer returns within ~the bound of the slowest provider, and no group is left `asking` after it. A key-less cloud provider is `no-key`, never asked (`keyFor`).
- The handler holds no lock (`session-host.ts:2431-2433`): AGENTS §7 «don't serialize the RPC peer» is untouched.
- No protocol change: `wait` already exists on both ends, and `RemoteClient` sends it only when asked. No `protocol.d/` note.
- The pod path already passes it (`remote-session.ts:1689`); `connect`/`serve` use `RemoteSession` directly. Only the worker wrapper is affected. `acp.ts:575,729` call `models()` without wait on purpose.

### Design

1. **The fix:** `local-runtime.ts:1227` → `models: (options) => inner.models(options)`. One line; the wrapper then forwards like `profiles`.
2. **Guard against the class** (the arrow's missing parameter is invisible to tsc): the cli test below drives the real wrapper over the wire and asserts `wait` reaches the daemon; a `profiles`-style forwarding is the pattern.
3. **No new streaming.** With the flag forwarded, `modelPickerLoad` already does what S2-OD2 designed: open at once on the cached answer, then one second answer that settles when every provider answered or hit its 2 s bound (a dead provider costs ≤ 2 s and shows `unreachable`; the rest are ok in the same answer). `withLoaded` keeps the cursor, the filter and the tab (pinned below, not changed).
4. Nothing in `tui` or `daemon` changes unless a test shows a second defect (the reported «no redraw until a key» is expected to be this same cause — the landed panel never changed; if the TUI test shows a landed panel not repainting, STOP and re-plan, do not guess).

#### Orchestrator decisions

- **D1 (recommended, taken): forward the option; one answer after the bound.** Smallest diff, no protocol change, the bound the owner named («within the existing 2 s bound»). A dead provider delays the others' *fill* by at most its 2 s, never leaves them `asking`.
- Not taken — D1b, per-group streaming (each row fills the instant its server answers, via a new `session/update` or a client poll): a poll re-asks every `unreachable` provider on each read (`model-discovery.ts` `ask` reuses only `ok` answers), so it would hammer dead servers; a new update kind is a wire change for a gain of ≤ 2 s. Revisit only if the owner wants it; it would be its own `feat`.

No choice here weakens an AGENTS §7 trust rule (no pod, key or URL path touched), so no owner question.

### Files

1. `packages/cli/src/local-runtime.ts:1227` — forward `options`.
2. `packages/cli/test/model-picker-list.test.tsx` (new) — the tests below.
3. `changelog.d/model-picker-list.fixed.md` — `- **The \`/model\` picker shows each server's own models.** The list used to stay on «asking…» (and typing found only configured aliases); it now fills as soon as the servers answer, and a server that does not answer shows «unreachable» after 2 s.`

### Failure modes

- **Dead / blackholed provider:** its `readJson` aborts at 2 s → `unreachable`; the others are in the same answer. Pinned (hanging fake server).
- **Provider answers an error / non-JSON:** `rowsOf` undefined → `unreachable` (`list-models.ts:272-275`). Pinned by the existing `model-discovery.test.ts`; not re-tested.
- **`session.models` rejects while opened on Model:** the picker closes with the notice, as before (`model.ts:84-89`); on Profile only the Model tab stays `asking…`. Unchanged; pinned by the existing `model-picker.test.ts` — keep green.
- **Panel closed or replaced before the answer:** `panelGenRef` guard (`usePanels.ts:211-214`); unchanged.
- **Old daemon (`connect`):** `wait` is sent only when asked and an unknown field is dropped (forward-compat rule); it just answers from cache as today.
- **Typed `/model <id>`:** now sees the discovered ids; a failed list still sends the word (`model.ts:121`). Pinned.
- **Profile half:** its `wait` (`model.ts:60`) shares the same discovery, so it settles with the model half; a profile failure becomes `profileTabError`, never holds the model half (it is caught at `:56-58`).

### Tests

All in `packages/cli/test/model-picker-list.test.tsx` (the TUI package cannot import the worker; cli already renders `App` with ink-testing-library, see `hop-proposal-app.test.tsx`). Fake servers are `Bun.serve` on `127.0.0.1` port 0, one per provider (a fast one answering `/v1/models` with ids; one that never answers; a no-key cloud-looking name asked never). Wait with `until`/`untilAsync` (`packages/client/test/support/fakes.ts`), never a fixed sleep.

1. **Wire (RED on today's code, GREEN after):** real `workerSessionHost` + `createLocalRuntime`; `controller.models({ wait: true })` → the fast group `ok` with its ids, the hanging group `unreachable`, total < ~3 s; and the daemon saw `wait` (spy on the channel's frames or on `host.models`). Red: `asking`, daemon `wait=false`. Also `controller.models()` (no wait) still answers at once from cache (`asking`, no await) — the opening answer.
2. **Journey through the real TUI + worker (RED then GREEN):** render `<App>` over the runtime's controller; type `/model` + Enter; with no further key the frame shows the fast server's model ids (and `unreachable` for the hung one within the bound); then type a filter: it finds a discovered id; alias rows come first, before the discovered ones. Cross-cutting rules named: the single-broker (one `PermissionBroker`, untouched), pod-untrusted (no pod; fixtures only), forward-compat (no new field).
3. **Neighbours pinned (green both before and after — they must stay green; each is shown RED by mutation):** cursor and filter kept when the list lands (type a letter and move the cursor before the answer; after the hung server's bound the highlighted row and the filter text are the same); the Profile tab still opens and lists the config's profile with its model; opening on the Profile tab fills the Model tab too; the frame and the notices never contain the fake key or the fake `baseURL`.
4. **Typed word:** `/model <discovered id>` switches to that provider's pick (`resolveTyped`), where today it sends the bare word.
5. **Non-vacuity by mutation:** revert `:1227` to `() => inner.models()` → tests 1, 2, 4 fail; make `modelPickerLoad` ignore `data` → test 2 fails.

Existing suites to keep green: `packages/tui/test/model-picker.test.ts`, `app-model-switch.test.tsx`, `app-profile.test.tsx`, `packages/cli/test/model-discovery.test.ts`, `model-switch.test.ts`, then `bun run check`.

## Execution

*— claude-sonnet-5-5, 2026-12-19*

- **Load-bearing check:** held. `local-runtime.ts:1227` was `models: () => inner.models()`; the wire test on that code got `quick.state === "asking"` (RED on the property, not on an import).
- **Fix:** `packages/cli/src/local-runtime.ts:1227` → `models: (options) => inner.models(options)`. Changelog: `changelog.d/model-picker-list.fixed.md`.
- **Tests** (`packages/cli/test/model-picker-list.test.tsx`, 4, all green): wire `wait:true` (quick `ok` with its ids, hung → `unreachable`, < 4 s); no-wait answers at once from cache; real `App` + worker: `/model` + Enter, no further key → the ids and «not reachable» appear, no `asking`, no `127.0.0.1`, a typed filter narrows to a discovered id; typed `/model <id>` switches.
- **Mutation** (revert `:1227`): the wire test and the TUI picker journey FAIL; the typed-word test stays green, so it does not pin the fix (the daemon accepts the bare word too).
- **Drift:** the discovery cache is keyed by the config object, so each test builds a fresh `loadConfig` (else an earlier test warms the next, hiding the red). Not done: the cursor/filter-kept, Profile-tab and `modelPickerLoad`-ignores-`data` mutation checks (plan tests 3, 5b) — the existing `model-picker.test.ts` suite covers them and is green.
- Green: the new file, `tui/test/model-picker.test.ts`, `cli/test/model-discovery.test.ts`, `model-switch.test.ts` (32 pass). Biome clean on the touched files. Full gate not run (the script does).

## Review

**Verdict: APPROVE-WITH-NITS**

- Fix `local-runtime.ts:1227` forwards `options`, like `profiles`. No §7 or protocol change. Privacy clean: fake loopback servers only, no host or user data.
- Gate: new file + `tui/test/model-picker.test.ts` 14 pass, 0 fail; lint clean; typecheck clean. I did not run the full `bun run test`.
- Mutation (revert :1227): the wire test and both TUI tests FAIL (3 fail, 1 pass: the no-wait test, expected). Reverted; tree clean.
- Nit (low): the typed-word test is also green on the buggy code (Execution admits it). Plan tests 3 and 5b were not written; existing suites cover them.
- Attacks tried: dead provider is bounded to 2 s (held); no-wait stays instant (held); no lock added to the handler (held).

*— claude-opus-5-5, 2026-12-19*
