# fix/mobile-lock-prompts-before-setting — the lock prompts only once its setting is known

> **Status:** implementation (APPROVED, owner-delegated)
> **Branch:** `fix/mobile-lock-prompts-before-setting`
> **Size:** S · **Blast:** contained · **Suited:** any model executes; standard Review
> **Changelog:** `changelog.d/mobile-lock-prompts-before-setting.fixed.md`
> **Ships:** TestFlight build 2, in parallel with the push fixes — touch only the lock files listed below.

## Context

*— claude-sonnet-5-5, 2026-11-29*

TestFlight build 1, owner's phone: lock delay «Never», yet every cold start (from
the icon too) asks the passcode. The reducer begins the launch episode with
`prompt: true` while the setting is still `loading`
(`apps/mobile/src/app-lock.ts:143-145,153-155`), so `LockGate` raises the OS auth
sheet at once (`apps/mobile/src/screens/LockGate.tsx:136-149`). The Keychain read
(`apps/mobile/App.tsx:3050-3051`) then lands `never` and unlocks
(`app-lock.ts:170-171`), but the sheet is already up.

Constraints (`docs/feat/mobile-lock.md:268-269`): F10 — a loading setting
**covers** the first frame; F11 — an unreadable setting reads `5m`, and then it
does prompt. Only the prompt waits for the setting.

**Repro** — `.tentacle/tmp/lock-never/repro.ts` (gitignored), run with `bun` on
2026-11-29 at branch head `b7a9259d`:

```ts
// Repro: cold start with the stored setting «never». Does the lock PROMPT before the read lands?
import { initialAppLock, lockView, reduceAppLock } from "../../../apps/mobile/src/app-lock.ts";
let t = 1000; let s = initialAppLock(() => t);
const step = (e: Parameters<typeof reduceAppLock>[1], label: string) => { s = reduceAppLock(s, e, t); const v = lockView(s); console.log(label.padEnd(28), JSON.stringify({ cover: v.cover, prompt: v.prompt, locked: v.locked })); };
// Order A: launch, app active, capability known, THEN the Keychain read lands
step({ type: "launch" }, "launch");
step({ type: "appState", state: "active" }, "appState active");
step({ type: "capability", capability: "ok" }, "capability ok");
step({ type: "loaded", setting: "never" }, "loaded never");
console.log("---- order B: read lands first");
t = 1000; s = initialAppLock(() => t);
step({ type: "launch" }, "launch");
step({ type: "loaded", setting: "never" }, "loaded never");
step({ type: "appState", state: "active" }, "appState active");
step({ type: "capability", capability: "ok" }, "capability ok");
```

```
launch                       {"cover":"lock","prompt":true,"locked":true}
appState active              {"cover":"lock","prompt":true,"locked":true}
capability ok                {"cover":"lock","prompt":true,"locked":true}
loaded never                 {"cover":"none","prompt":false,"locked":false}
---- order B: read lands first
launch                       {"cover":"lock","prompt":true,"locked":true}
loaded never                 {"cover":"none","prompt":false,"locked":false}
appState active              {"cover":"none","prompt":false,"locked":false}
capability ok                {"cover":"none","prompt":false,"locked":false}
```

Order B also prompts at `launch`: `LockGate` dispatches `launch` before any
`loaded` (`LockGate.tsx:100-112`), so the first view already asks.

## Implementation

*— claude-sonnet-5-5, 2026-11-29* · **APPROVED** (owner delegated the details)

### Load-bearing assumption

Every **automatic** authentication of the app lock comes from `view.prompt`, so
holding `view.prompt` false while `loading` stops the early sheet, and the
`false → true` change on `loaded` raises it. Proof:

- The lock's only automatic call is the effect keyed on `view.prompt`
  (`LockGate.tsx:136-149`). The other call is the Unlock button's press handler
  (`:151-163`). `App.tsx:3291` passes `authenticate` to the notification answer
  path (`src/notification-answer.ts:160`), which is not the app lock.
- `loaded` is dispatched through the same `dispatch`, which sets the view state
  (`LockGate.tsx:87-95,108-112`).
- With the one-line change applied to a scratch copy, `loaded 5m` yields
  `prompt: true` and `loaded never` yields `false` (see *Tests*).

### Preconditions

- `lockView` is the one producer of the view: `dispatch` and `view()` both use it
  (`app-lock.ts:335-343`).
- `cover` and `locked` do not depend on `prompt` (`app-lock.ts:300-301`).
- The setting starts `loading` (`App.tsx:2993`; `app-lock.ts:126`) and leaves it
  when the read resolves (`App.tsx:3050-3051`).
- The read resolves on a Keychain error and on a bad record, with `5m`
  (`src/lock-settings-store.ts:54-76,96-103`).
- Both `LockGate` mounts (loading spinner and navigator) get the same
  `lockGateDeps` (`App.tsx:3538,3547`).

### Design

One condition in `lockView` (`app-lock.ts:308`):

```ts
prompt: state.prompt && state.appState === "active" && state.setting !== "loading",
```

The reducer keeps its state transitions. The episode's `prompt` stays pending in
state while `loading`; `loaded(never)` clears it (`app-lock.ts:170-171`), and any
other delay keeps the episode (`:174`), so the view releases it once, as soon as
the app is also `active`. `LockGate`'s `prompted` ack then consumes it (`:290`).

Update the comments that now say less than the code does: the `LockView.prompt`
doc (`app-lock.ts:57`), the comment above the changed line (`:305-307`: add «and
a known setting: `never` must not raise a sheet»), and the F10 clause in the
module header (`:18`: covered, **not prompted**).

This narrows D1's «`prompt` is true once per lock episode, only when the app is
`active`» (`docs/feat/mobile-lock.md:133`) by one condition, «and the setting is
known». This doc records the amendment.

#### Orchestrator decisions

1. **Where the gate lives — in `lockView` (chosen).** The alternative, not setting
   `prompt` in `beginEpisode` and re-raising it in `onLoaded`, changes three
   transitions (`beginEpisode`, `returnToActive`, `onLoaded`) for the same view.
2. **The Unlock button while `loading` — unchanged (chosen).** It is a user's
   tap, not an automatic prompt; hiding it would remove the only way in if a read
   ever hung.
3. **No timeout on the read (chosen).** A read that never settles stays covered,
   as today. A timeout would have to guess a delay; no hang has been observed.
4. **No trust rule is weakened:** `cover` and `locked` are byte-for-byte the same
   logic. No owner question.

### Files

1. `apps/mobile/src/app-lock.ts` — the condition and the three comments.
2. `apps/mobile/test/app-lock.test.ts` — tests below.
3. `changelog.d/mobile-lock-prompts-before-setting.fixed.md`:
   `- **With the app lock set to «Never», the iPhone app no longer asks for Face ID or the passcode when it starts.** The app stays covered while the setting is read, and asks only if the setting calls for a lock.`

Not touched: `LockGate.tsx`, `App.tsx`, `lock-settings-store.ts`, `lock-auth.ts`,
push files.

### Failure modes

| case | how state converges |
|---|---|
| Unreadable / unknown record, Keychain error | reads `5m` → covered, one prompt (F11; tested) |
| Read never settles | covered, no auto prompt, Unlock button present. A successful tap leaves the cover up (`app-lock.ts:301`), as today |
| Setting lands while `inactive` | prompt held by the `active` gate, raised once on `active` (tested) |
| Background → active while `loading` | covered, no prompt; raised on `loaded` (tested) |
| Background while `loading`, `loaded(5m)` before return | the background episode has no prompt (`app-lock.ts:144,190-191`); `returnToActive` or a new episode raises it on `active` (`:204-224`) |
| Cancel / fail after the prompt | unchanged: no automatic re-prompt (F5) |
| Unlock tapped and succeeding before `loaded` (non-`never`) | `loaded` begins a new episode and prompts again (`app-lock.ts:174`). Pre-existing, fail-closed, needs a tap faster than the read |

### Tests

In `apps/mobile/test/app-lock.test.ts`.

**Change one existing test** (`:92-99`, «the lock asks once at launch…»): line 94
becomes `expect(h.dispatch({ type: "launch" }).prompt).toBe(false);`. It pinned
the bug. The `loaded 5m → prompt: true` assertion stays.

**Add** (reuses `harness()`; add the import
`import { createLockSettingStore } from "../src/lock-settings-store.ts";`):

```ts
describe("the prompt waits for the setting (fix/mobile-lock-prompts-before-setting)", () => {
  const covered = { cover: "lock", locked: true, prompt: false } as const;

  test("while loading: covered and locked, never a prompt (F10)", () => {
    const h = harness();
    expect(h.dispatch({ type: "launch" })).toMatchObject(covered);
    expect(h.dispatch({ type: "appState", state: "active" })).toMatchObject(covered);
    expect(h.dispatch({ type: "capability", capability: "ok" })).toMatchObject(covered);
  });

  test("loading -> loaded(never) never prompts", () => {
    const h = harness();
    const views = [
      h.dispatch({ type: "launch" }),
      h.dispatch({ type: "appState", state: "active" }),
      h.dispatch({ type: "capability", capability: "ok" }),
      h.dispatch({ type: "loaded", setting: "never" }),
    ];
    expect(views.map((view) => view.prompt)).toEqual([false, false, false, false]);
    expect(views.at(-1)).toMatchObject({ cover: "none", locked: false });
  });

  test("loading -> loaded prompts once, active: immediately / 5m / 1h", () => {
    for (const setting of ["immediately", "5m", "1h"] as const) {
      const h = harness();
      expect(h.dispatch({ type: "launch" }).prompt).toBe(false);
      h.dispatch({ type: "capability", capability: "ok" });
      expect(h.dispatch({ type: "loaded", setting })).toMatchObject({
        cover: "lock",
        prompt: true,
      });
      expect(h.dispatch({ type: "prompted" }).prompt).toBe(false);
      h.dispatch({ type: "appState", state: "inactive" });
      expect(h.dispatch({ type: "appState", state: "active" }).prompt).toBe(false);
    }
  });

  test("a setting that lands while inactive is prompted on `active`, once", () => {
    const h = harness();
    expect(h.dispatch({ type: "launch" }).prompt).toBe(false);
    h.dispatch({ type: "appState", state: "inactive" });
    expect(h.dispatch({ type: "loaded", setting: "5m" }).prompt).toBe(false);
    expect(h.dispatch({ type: "appState", state: "active" }).prompt).toBe(true);
    expect(h.dispatch({ type: "prompted" }).prompt).toBe(false);
  });

  test("background while loading: no prompt until loaded", () => {
    const h = harness();
    expect(h.dispatch({ type: "launch" }).prompt).toBe(false);
    h.dispatch({ type: "appState", state: "background" });
    h.advance(1000);
    expect(h.dispatch({ type: "appState", state: "active" })).toMatchObject(covered);
    expect(h.dispatch({ type: "loaded", setting: "5m" }).prompt).toBe(true);
  });

  test("an unreadable setting reads 5m and then DOES prompt (F11)", async () => {
    const store = createLockSettingStore({
      kv: {
        get: () => Promise.reject(new Error("keychain locked")),
        set: () => Promise.resolve(),
        delete: () => Promise.resolve(),
      },
      keychainAccessible: 0,
    });
    const h = harness();
    expect(h.dispatch({ type: "launch" }).prompt).toBe(false);
    const read = await store.read();
    expect(read.delay).toBe("5m");
    expect(h.dispatch({ type: "loaded", setting: read.delay })).toMatchObject({
      cover: "lock",
      prompt: true,
    });
  });
});
```

**Planner's dry run** (2026-11-29, scratch copy in
`.tentacle/tmp/mobile-lock-prompts-before-setting/`, new tests in their own file;
the worktree's code is unchanged):

- current code, existing test unedited: `32 pass, 6 fail` — all six new tests, on
  their `prompt` assertions;
- with the condition, existing test unedited: `37 pass, 1 fail` — only
  `app-lock.test.ts:94` (`Expected: true, Received: false`);
- with the condition and line 94 updated: `38 pass, 0 fail`;
- repro on the fixed copy:

```
---- loaded never
launch                       {"cover":"lock","prompt":false,"locked":true}
appState active              {"cover":"lock","prompt":false,"locked":true}
capability ok                {"cover":"lock","prompt":false,"locked":true}
loaded never                 {"cover":"none","prompt":false,"locked":false}
---- loaded 5m
launch                       {"cover":"lock","prompt":false,"locked":true}
appState active              {"cover":"lock","prompt":false,"locked":true}
capability ok                {"cover":"lock","prompt":false,"locked":true}
loaded 5m                    {"cover":"lock","prompt":true,"locked":true}
```

The executor shows red on the real test file before editing `app-lock.ts`, then
runs `bun test apps/mobile/test/app-lock.test.ts` and `bun run check`.

**Not verified here:** the iOS sheet itself. Check on build 2 (or a simulator with
Face ID enrolled): «Never» → cold start shows no system sheet; «5 minutes» → cold
start asks once.

### Notes / debt (read from code, not reproduced)

`capability(none)` arriving before `loaded(5m)` leaves `prompt: true` on a device
with no passcode: `onLoaded` begins an episode (`app-lock.ts:174`) and the view's
`prompt` does not consult `canLock` (`:308`). Present before this change and not
altered by it; a candidate follow-up.

## Execution

*— claude-sonnet-4-5, 2026-11-29*

**Load-bearing check re-run first, passed.** `LockGate.tsx:136-149` is still the
only automatic `authenticate()` call (keyed on `view.prompt`, guarded by
`asking.current`); the other is the Unlock button (`:151-163`); `loaded` reaches
the state through the same `dispatch` (`:87-95, 105, 110-112`). `App.tsx:2993`
starts the setting `loading`, `:3050-3051` dispatches it from the Keychain read,
and the unrelated notification path is `:3291`. No drift from the plan.

**Repro on branch head `a06fa1e5`** (`.tentacle/tmp/mobile-lock-prompts-before-setting/repro.ts`)
— as the Context records: `launch` / `appState active` / `capability ok` all
report `prompt:true` while the setting is `loading`, for `never` AND for `5m`.

**Steps, in order:**

1. Tests added first (`apps/mobile/test/app-lock.test.ts`): the import of
   `createLockSettingStore` and the new `describe("the prompt waits for the
   setting…")` block, exactly as *Tests* specifies. **RED on unchanged code:
   `32 pass, 6 fail`** — all six new tests, every one on its `prompt`
   assertion (matches the planner's dry run).
2. `apps/mobile/src/app-lock.ts:308` — the one condition
   (`prompt: … && state.setting !== "loading"`), plus the three comment updates
   the Design names: the module header's F10 clause (`:18-20`), the
   `LockView.prompt` doc (`:57-60`), and the comment above the condition
   (`:305-310`).
3. **GREEN after the condition, before touching the old assertion:
   `37 pass, 1 fail`** — only `app-lock.test.ts:95`, `Expected: true,
   Received: false`, i.e. the line the plan says pinned the bug. It became
   `.toBe(false)`.
4. **`38 pass, 0 fail`**; repro now: `launch`/`active`/`capability` report
   `prompt:false` for both settings, `loaded never` → `cover:"none",
   prompt:false`, `loaded 5m` → `cover:"lock", prompt:true`. Matches the plan's
   fixed-copy output.
5. `changelog.d/mobile-lock-prompts-before-setting.fixed.md`, the plan's bullet
   verbatim. No protocol/schema change (nothing to regenerate).

**Drift (one, deliberate):** the old test's *title* also changed — «the lock asks
once at launch…» → «the lock asks once **the setting is known**…». The plan
changed only its assertion; after the fix the old title asserted the opposite of
what the test pins, which would mislead the next reader. The assertion body is
otherwise the plan's.

**Mutation checks** (`§9` non-vacuity; each reverted immediately):

| mutation | result |
|---|---|
| gate removed (`prompt: state.prompt && active`) | `31 pass, 7 fail` — the 6 new tests + the updated launch assertion |
| wrong gate shape (`state.setting !== "never"`, i.e. skip instead of wait) | `31 pass, 7 fail` — same 7: loading still prompts, so the suite does not accept the plausible-but-wrong fix |
| `DEFAULT_LOCK_DELAY` temporarily `"never"` (`lock-settings-store.ts`) | `37 pass, 1 fail` — only the F11 test (`an unreadable setting reads 5m…`), so that row of the failure-mode table is really pinned |
| correct gate restored | `38 pass, 0 fail`; `git diff --stat` shows only the two files of *Files* |

**Gate:** not run in full here (the orchestrator's script runs `bun run check`
after the executor). Narrow runs only: `bun test apps/mobile/test/app-lock.test.ts`
(38/0) and `bunx biome check apps/mobile/src/app-lock.ts
apps/mobile/test/app-lock.test.ts` → clean.

**Not verified here:** the iOS sheet itself on a device — as the plan says,
confirm on build 2 (or a Face ID simulator): «Never» → cold start shows no
system sheet; «5 minutes» → cold start asks once.

## Review

**Verdict: APPROVE** — no HIGH or MEDIUM findings.

**Checks:** `app-lock.test.ts` 38 pass, 0 fail; `bun run lint` clean;
`bun run typecheck` clean. The full `bun run test` was **not** run (the review
brief limited tests to the touched file), so the merge gate still has to run it.

**Mutations** (made one at a time and reverted; the code was back to a clean tree):

| mutation | result |
|---|---|
| remove the `loading` gate (the old logic) | 7 fail |
| `loaded` drops the pending prompt | 5 fail |
| `never` keeps the pending prompt | 1 fail |
| remove the `loading` clause from `cover` (line unchanged by this diff) | 38 pass: not pinned on its own |

The last row is a low, older gap: `locked` also covers the normal launch.

**Premises checked:** TRUE: the only automatic call is `LockGate.tsx:136-149`;
no other app source reads the lock view's `prompt`; the read is at
`App.tsx:3050-3051`; read errors and bad records give the default
(`lock-settings-store.ts`); both `LockGate` mounts share `lockGateDeps`. The
symptom was reproduced through the first mutation, not by a run on `main`.

**Attacks tried** (read from code):
- Fail-open: `cover` and `locked` are unchanged. No finding.
- `loaded` lands while a tapped Unlock is running: `asking` blocks a second
  sheet, and `authResult` clears the pending prompt. No finding.
- Background or `inactive` while loading: the prompt stays pending or is raised
  again on return (also tested). No finding.
- `LockGate` swapping from spinner to navigator: same root element type, so it
  is not remounted. No finding.
- Unlock succeeds before `loaded`, and `capability(none)` arrives before
  `loaded`: both are older behaviour, already listed in the doc.

**Not verified:** a `LockGate` render run end to end, and the iOS sheet
(build 2 or a simulator).

**Executor:** the diff matches the plan and stays in scope.

*— claude-sonnet-5-5, 2026-11-29* (the brief asked for a `claude-opus-5-5`
signature, but this session's model ID is `claude-sonnet-5-5`. It is the same
model as the planner, in a fresh context, so they may share blind spots.)
