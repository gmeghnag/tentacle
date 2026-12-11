# fix/mobile-remove-project-slow — «Remove from this iPhone» removes the row at once

> **Status:** implementation (APPROVED, owner delegated the details) · execution · review
> **Branch:** `fix/mobile-remove-project-slow`
> **Type:** fix · **Size:** S · **Blast:** contained (mobile only; no protocol, persisted format or §7 invariant) · **Suited:** Sonnet exec, standard review
> **Changelog:** `changelog.d/mobile-remove-project-slow.fixed.md`

## Context

*— claude-sonnet-5-5, 2026-12-11*

Owner, real iPhone, 2026-12-11. Computers screen, a project row in «Pair again —
tentacle now signs in post-quantum» (old pre-PQ pairing, offline): ••• →
«Remove “…” from this iPhone» → «Remove». Nothing happens; the row disappears
seconds or minutes later. Removal is local (Keychain record), so it must be
immediate whatever the computer's state.

Causes, by evidence:

1. **The screen is never told** (the owner's case). `ComputersRoute` draws its
   own `sections` state (`App.tsx:1305`, painted at `:1355`, `:1381`). Confirm
   does `void onRemove(row)` (`App.tsx:1637-1640`). That removes the record and
   calls `reload()` (`:3836-3845`), which updates `App`'s `computers`
   (`:3278`), not the route's `sections`. The row goes only at the next re-read:
   a `tick` or a focus. The 15 s tick exists only if some row is `stopped` /
   `unreachable` / `checking` (`project-rows.ts:149-166`). With only `repair`
   rows there is none (repro C), so the row stays until the app returns to the
   foreground.
2. **A second wait for offline rows.** `forgetComputer` awaits
   `links.release` (`computer-memory.ts:65`), and `release` awaits the dial
   still in flight (`link-registry.ts:69-80`), then `close()`. `SOURCE.remove`
   does not even start until then (repro A). A `repair` row is never dialled by
   the probe (`probe-round.ts:28-42`), so this is not the owner's row, but it is
   any stopped / unreachable one.
3. **Same path, found by the repro:** the push directory is rewritten
   *before* the record is removed (`computer-memory.ts:91-92`; repro B), so the
   notification extension keeps the removed computer's pinned key until some
   later rewrite.

Ruled out: the store's `serialise` queue (`computer-store.ts:432-441`) holds
only Keychain reads and writes, no network; `reload()` only lists the store
(`App.tsx:3278-3290`), it dials nothing.

**Repro** (`.tentacle/tmp/mobile-remove-project-slow/repro.ts`, run 2026-12-11,
`bun repro.ts`; it imported the main checkout's `apps/mobile/src`, because the
worktree has no installed packages):

```ts
const { createLinkRegistry } = await import(`${M}/link-registry.ts`); // M = apps/mobile/src
const { withForgottenRecord } = await import(`${M}/computer-memory.ts`);
const { projectSections, reprobeDelay } = await import(`${M}/project-rows.ts`);
const noop = { delete: () => {} };
const within = (p) => Promise.race([p.then(() => "done"), Bun.sleep(300).then(() => "STILL PENDING after 300ms")]);
// A
const log = [];
const dialling = createLinkRegistry({ open: () => new Promise(() => {}), close: async () => {} });
void dialling.get("a");
const p = withForgottenRecord({ links: dialling, diagnoses: noop, records: noop }, "a", async () => { log.push("SOURCE.remove"); });
console.log("A pending dial:", await within(p), "steps run:", JSON.stringify(log));
// B
const order = [];
const idle = createLinkRegistry({ open: async () => 1, close: async () => {} });
await withForgottenRecord({ links: idle, diagnoses: noop, records: noop, pushDirectory: async () => { order.push("pushDirectory"); } }, "a", async () => { order.push("SOURCE.remove"); });
console.log("B order:", order.join(" -> "));
// C
const sections = projectSections([{ id: "a", name: "pc", repair: true }, { id: "b", name: "pc", repair: true }], []);
console.log("C states:", sections[0]?.rows.map((r) => r.state).join(","), "| reprobeDelay:", reprobeDelay(sections, 0, undefined));
process.exit(0);
```

```
A pending dial: STILL PENDING after 300ms steps run: []
B order: pushDirectory -> SOURCE.remove
C states: repair | reprobeDelay: undefined
```

Not shown on a device or simulator: that the screen keeps the row (cause 1 is
read from the code plus repro C). The simulator check below covers it.

## Implementation

*— claude-sonnet-5-5, 2026-12-11* — **APPROVED**

#### Orchestrator decisions

- Optimistic: the row leaves the list at the tap on «Remove», before any
  Keychain call. If the delete fails, the row is re-read and an error banner
  says so.
- Link teardown is never awaited, for removal and re-pair alike.
- A dial that lands after its entry was released closes itself and has no side
  effects.
- Cause 3 is fixed here (same path, a few lines).
- No new confirmation, wording or screen; the existing banner shows the error.
- No §7 trust rule is touched: nothing is revoked on the computer, as before.

### Load-bearing assumption

`LinkRegistry.release` drops the entry **synchronously** before its first await
(`link-registry.ts:74` then `:75`). So not awaiting it cannot hand the dead link
to a later `get`: that call dials again.

### Preconditions

- `sections` is projected only from `inputsRef` through `sectionsOf`
  (`App.tsx:1355`, `:1381`, and the `built` line before `:1446`).
- A tick re-runs the focus effect and its cleanup sets `live = false`, so the
  older read can no longer paint; until then it can, with the removed record in
  its list. The filter below covers that window.
- `setError(undefined)` runs on every landed probe (`App.tsx:1392`, `:1439`,
  `:1550`), so the removal error needs its own state.
- `setPush` / `setAddresses` / `setProject` never recreate an unlisted record
  (`computer-store.ts:567-660`), so late callbacks cannot resurrect it.

### Design

1. **`src/computer-removal.ts`** (new, pure), `createRemovals()`:
   - `run(id, { repaint, remove, reread, failed })`: hide `id`, `repaint()`,
     `await remove()`. Success: mark it settled, `reread()`. Failure: unhide,
     `repaint()`, `failed(error)`, `reread()`.
   - `visible(inputs)`: `SectionInputs` without hidden records, `records` and
     `observations` kept parallel.
   - `startRead(inputs)`: called when a new read starts: returns the pruned
     inputs and forgets settled ids (so a later re-pair of that id shows).
2. **`ComputersRoute`**: one `useRef(createRemovals())`. All three `sectionsOf`
   paint sites go through `visible`. The focus effect starts with `startRead`.
   `onRemoveConfirmed`: `supersede()`, clear `removeError`, `run(...)` with
   `reread = setTick(n => n + 1)`. Banner: `error={removeError ?? error}`, text
   «Couldn't remove “<label>” — <errorText>». No `void onRemove(row)`.
3. **`computer-memory.ts`**:
   - `forgetComputer`: `void memory.links.release(id).catch(() => {})`.
   - new `removeComputer(memory, id, remove)`: `forgetComputer`, then
     `await remove()`, and in a `finally`
     `await memory.pushDirectory?.().catch(() => undefined)` (after the delete,
     also after a half-done one). It rejects when `remove` rejects.
   - `withForgottenRecord` unchanged (re-pair: the record is already replaced).
4. **`link-registry.ts`**: `open(id, wanted: () => boolean)`, with
   `wanted = () => entries.get(id) === entry`.
5. **`App.tsx` `LINKS.open`**: right after `openComputer`, before `LIVE_LINKS` /
   `CLIENTS` / `followLinkUp` / `foldDiscovery`: if `!wanted()`,
   `void link.close().catch(() => {})` and throw.
6. **`App.tsx` `onRemove`**: `removeComputer(MEMORY, row.id, async () => {
   PUSH.forget(row.id); await SOURCE.remove(row.id); })`, then `reload()` and the
   existing last-removal reset to `Pair`.

### Files

`apps/mobile/`: `src/link-registry.ts` · `src/computer-memory.ts` ·
`src/computer-removal.ts` (new) · `App.tsx` · tests below ·
`changelog.d/mobile-remove-project-slow.fixed.md` (repo root).

### Failure modes

| Case | Result |
|---|---|
| Dial pending or computer unreachable | Row gone at the tap; dial lands, closes itself |
| `close()` hangs or rejects | Background, ignored |
| Keychain index write fails | Row returns, banner |
| Index written, item delete fails | Row stays gone (the re-read says so), banner; orphan item as F-P14 |
| Push directory rewrite fails | Swallowed, as today |
| Older probe round lands during removal | Filtered by `visible` |
| Last record removed | Reset to `Pair`; on failure no reset |
| Two removals at once | Independent ids; store writes serialised |

### Tests

Red first, on the assertion (add an empty stub for the new module so the red is
not an import error).

- `test/computer-memory.test.ts`: **removal completes without waiting on the
  network**: real registry with a never-resolving `open`; `forgetComputer`
  settles and the next step runs (a flag after one macrotask, no timed sleep).
  `removeComputer`: order `remove` → `pushDirectory`; a rejecting `remove`
  rejects and still rewrites. The existing `closed` assertion may need to poll,
  since the close is now in the background.
- `test/link-registry.test.ts`: `wanted()` is true while dialling, false after
  `release` and `closeAll`; the next `get` dials afresh.
- `test/computer-removal.test.ts` (new): never-resolving `remove` → the first
  `repaint` already lacks the row; rejection → row back and `failed` called;
  success → a stale round stays filtered until `startRead`.
- Source guards (`App.tsx` cannot be imported):
  `test/pairing-wiring-guards.test.ts` and
  `test/artifact-cache-wiring.test.ts` move to `removeComputer(MEMORY, row.id`;
  new guards: confirm calls `.run(`, no `void onRemove(row)`, `LINKS.open`
  checks `wanted()`.
- Mutations to run: await `release` again; drop `visible` from `paint`.
- Journey test: none (one client).

**Simulator check:** with at least two records paired and their daemons stopped,
Remove one: the row is gone on the next assert and the other stays. Flow
`16-remove-computer` still passes (it removes the last record, which is why it
never caught this). If two records cannot be set up, say so in Execution.

**Live use:** the owner removes an offline / pair-again row on the iPhone.

## Execution

*— claude-sonnet-5-5, 2026-12-11*

**Load-bearing check** (`.tentacle/tmp/mobile-remove-project-slow/load-bearing.ts`:
`get`, un-awaited `release`, `get` over a never-resolving `open`): holds.

```
dials after un-awaited release + get: 2
```

**As built**, in the plan's order. The worktree had no packages:
`bun install --frozen-lockfile` first.

- `link-registry.ts`: `open(id, wanted)`.
- `computer-memory.ts`: the release is not awaited; new `removeComputer`.
- `computer-removal.ts` (new): `createRemovals` (`run` / `visible` / `startRead`).
- `App.tsx`: `LINKS.open` checks `wanted()`; `ComputersRoute` paints through
  `visible`, its confirmation calls `run`, banner `removeError ?? error`;
  `onRemove` calls `removeComputer`, then `reload()`.

No design drift.

**Red first** (module stubbed, on the assertions): registry + removal run
`19 pass, 8 fail` (2 `wanted`, 6 removal); `computer-memory` `11 pass, 5 fail`;
the two wiring-guard files `9 pass, 5 fail`. Green after: `bun test
apps/mobile/test` `6929 pass, 0 fail`; `tsc -p apps/mobile` clean; Biome clean on
the changed files.

**Mutations** (each reverted):

| Mutation | Red |
|---|---|
| `await memory.links.release(id)` | «forgetComputer settles while the dial is still in flight» (run with `-t`: the whole file hangs on the never-landing dial) |
| `paint` without `visible` | «every paint of the Computers rows filters …» |
| `if (false)` for `if (!wanted())` | «a dial that lands unwanted closes itself …» |
| drop `hidden.add(id)` | all 6 `createRemovals` tests |

**Simulator.** The plan's two-record check was NOT run: the harness has one
`serve`, so a flow can pair one record only. That a list keeping other rows drops
the removed one is therefore proven by the unit and source tests only. Flow 16
has no red on the base commit either (it removes the last record). It passes
here (`scripts/e2e-gate.sh <udid> --only 16-remove-computer`, run
`1796984668889`):

```
16-remove-computer  PASS    60       1
GATE PASS — 1 passed, 0 failed, 0 known-bug, 0 quarantined (of 1; 60 s)
```

**Left over:** a tap on ANOTHER row during the delete itself starts a read that
may still list the removed record; if its probe lands after the removal's own
re-read, the row shows until the next read.

**Live use:** pending (owner: remove an offline / pair-again row on the iPhone).

## Review

*— claude-opus-5-5, 2026-12-11* (signature as assigned by the spawn brief; the
session reports its model as claude-sonnet-5-5, the same family as the planner,
so shared blind spots are possible)

**Verdict: APPROVE.** No HIGH or MEDIUM finding.

**Gate:** `bun test apps/mobile/test` 6929 pass, 0 fail (touched files 46 pass);
`bun run lint` and `bun run typecheck` clean. Full `bun run test` not run.
Simulator, run `1796985487756`: `16-remove-computer PASS`, `GATE PASS — 1 passed,
0 failed`. No red run on the base: no flow changed, and flow 16 removes the last
record, so it does not show this fix.

**Premises:** `release` drops the entry before its first await TRUE; every row
paint goes through `visible` TRUE; a landed probe clears `error` TRUE; the
network wait on removal is gone TRUE. The device symptom was not reproduced.

**Mutations** (each reverted, tree clean): `startRead` without pruning, without
forgetting settled ids, and `run` without the failure repaint: each RED.

**Attacks tried** (nothing above low): stale dial rejecting its old callers, or
double close via `release` / `closeAll` (none); re-dial during the delete (a
window of Keychain milliseconds, shorter than before); failure after a new read
had pruned the row (the re-read restores it); tap read racing the removal
(superseded); un-awaited close on re-pair (old and new client stay apart);
`removeError` is cleared only by the next removal (low, needs a Keychain
failure). Scope is this task only.

**Still open:** live use on the iPhone, so the task stays in `execution`.
