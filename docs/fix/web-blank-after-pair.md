# fix/web-blank-after-pair — the web page goes blank once the session opens

> **Status:** implementation (APPROVED)
> **Branch:** `fix/web-blank-after-pair`
> **Size:** S · **Blast:** cross-module · **Suited:** any executor (one function in `apps/web`, two tests); standard Review that re-runs the repro
> **Changelog:** `changelog.d/web-blank-after-pair.fixed.md`

## Context

*— claude-opus-5-5, 2026-12-10*

**Owner bug, 10/12 10:35 (live).** Build 13 on the phone, the assistant daemon on
main `aa8bbd97` (protocol 37). The phone confirms «Connect a browser» from the QR,
and web.tentacle.so turns into an **empty white page**. The browser chrome is
still there and the page area is blank (owner screenshot, gitignored:
`.tentacle/tmp/web-blank-after-pair/owner-blank-page.png`).

**The daemon side works.** The daemon log shows `web-grant <id> by <device>
scope=chat ttl=8h`, then `relay-open`, then `web-open <id>` on each of the three
tries (10:33:06, 10:33:47, 10:35:02). The owner revoked the last one by hand
(`web-grant-ended … reason=revoked`). So the page got past the dial and the
handshake. It failed at or after `attached`, which is when the page switches to the
`Session` screen.

**Characterised.** *Trigger:* the first render of the `Session` screen.
*Magnitude:* the whole page every time, from the first build of the web chat on.
*Collateral:* none on the daemon. A version skew cannot cause this: a refused
`initialize` ends in `startWebSession`'s catch (`apps/web/src/web-session.ts:323-326`),
which shows the «ended» screen, not a blank page.

**Root cause (proven by the repro below).** `Session` subscribes React with
`useSyncExternalStore(session.subscribe, session.view)`
(`apps/web/src/screens/Session.tsx:26`). But `view()` builds a **new object on
every call** (`apps/web/src/web-session.ts:452-468`, `view: () => ({ … })`). React
requires `getSnapshot` to return the same value (`Object.is`) until the store
changes. React therefore sees the snapshot "change" after every commit and
re-renders. That loops until React throws error #185 ("Maximum update depth
exceeded"; in development it first warns "The result of getSnapshot should be
cached to avoid an infinite loop"). The page has no error boundary, so React 19
unmounts the whole root, which leaves a blank page. The bug has been there since
`286fec37` (`feat(web-app-chat): exec`, 09/12). The other store,
`useSyncExternalStore(driver.subscribe, driver.state)` (`apps/web/src/App.tsx:18`),
is stable: `driver.state` returns a variable that only `dispatch` replaces
(`apps/web/src/link-driver.ts:59-61,153`). These two are the only
`useSyncExternalStore` uses in `apps/web/src`.

**Deployed bundle vs main: not verified here.** This planner's sandbox could not
fetch web.tentacle.so (the request was denied). It does not affect the diagnosis:
every bundle built since `286fec37` has the bug, and a protocol skew would show the
«ended» screen instead (see above). **What to deploy after merge** (orchestrator,
recipe in the hosting memory): `bun run web:build` on the merged main. Then copy
`apps/web/dist` to the web.tentacle.so static root, run restorecon, reload caddy,
and check that `https://web.tentacle.so/BUILD-SHA256` equals the local
`dist/BUILD-SHA256`. That one redeploy also brings the bundle's protocol up to the
daemon's.

**Repro** (10/12, run from the worktree root on `fix/web-blank-after-pair` =
main `fa9098fe`). It uses the real `startWebSession` over the real in-process
`serve`-shaped daemon from `apps/web/test/support/daemon.ts`. It mounts a real
react-dom 19 root (from `apps/web`) on a component that does only what `Session`
does: `useSyncExternalStore(session.subscribe, session.view)`. The root sits on a
minimal fake container, enough for a component that renders `null`. With the
argument `cached`, the component reads a snapshot rebuilt once per store
notification instead. That is the property the fix gives.

```ts
// .tentacle/tmp/web-blank-after-pair/repro.ts — run: NODE_ENV=production|development bun <it> [cached]
const W = "<worktree root>";
const React = await import(`${W}/apps/web/node_modules/react/index.js`);
const { createRoot } = await import(`${W}/apps/web/node_modules/react-dom/client.js`);
const { startWebSession } = await import(`${W}/apps/web/src/web-session.ts`);
const { newSpy, phoneOn, serveHost, webDialer } = await import(`${W}/apps/web/test/support/daemon.ts`);

const { host } = serveHost([]);
phoneOn(host);
const web = await startWebSession({
  channelFactory: webDialer(() => host, newSpy()),
  sessionId: "S",
  version: "0.14.0",
  onEnded: (why: string) => console.log("onEnded", why),
});
if (web === null) throw new Error("no session");
console.log("view() === view():", web.view() === web.view());

const doc = { nodeType: 9, addEventListener() {}, removeEventListener() {} };
const container = {
  nodeType: 1, nodeName: "DIV", ownerDocument: doc,
  addEventListener() {}, removeEventListener() {}, removeChild() {}, appendChild() {}, insertBefore() {},
};
(doc as { documentElement?: unknown }).documentElement = container;
class HTMLIFrameElement {}
const win = { event: undefined, HTMLIFrameElement, document: doc };
(doc as { defaultView?: unknown }).defaultView = win;
(doc as { activeElement?: unknown }).activeElement = null;
(container as { namespaceURI?: string }).namespaceURI = "http://www.w3.org/1999/xhtml";
(container as { tagName?: string }).tagName = "DIV";
(globalThis as { window?: unknown }).window = win;
(globalThis as { HTMLIFrameElement?: unknown }).HTMLIFrameElement = HTMLIFrameElement;

let snap = web.view();
web.subscribe(() => { snap = web.view(); });
const getSnapshot = process.argv[2] === "cached" ? () => snap : web.view;
let renders = 0;
function Probe() {
  React.useSyncExternalStore(web.subscribe, getSnapshot);
  renders++;
  return null;
}
const errors: string[] = [];
const root = createRoot(container, {
  onUncaughtError: (e: Error) => errors.push(`uncaught: ${String(e.message).slice(0, 160)}`),
});
root.render(React.createElement(Probe));
await new Promise((r) => setTimeout(r, 300));
console.log("NODE_ENV:", process.env.NODE_ENV ?? "(unset)", "renders:", renders);
console.log("errors:", errors.length === 0 ? "none" : errors.join("\n"));
web.close();
process.exit(0);
```

Output, as on main (`session.view` passed straight in, as `Session.tsx` does):

```
view() === view(): false
NODE_ENV: production renders: 54
errors: uncaught: Minified React error #185; visit https://react.dev/errors/185 …
---
view() === view(): false
The result of getSnapshot should be cached to avoid an infinite loop
NODE_ENV: development renders: 54
errors: uncaught: Maximum update depth exceeded. This can happen when a component repeatedly calls setState …
```

Output with `cached` (one snapshot per notification, the fix's property):

```
NODE_ENV: production renders: 1
errors: none
NODE_ENV: development renders: 1
errors: none
```

(Setup note for the executor: in a fresh worktree, `apps/web` tests fail with
`Cannot find module '@tentacle/client'` until `bun install --frozen-lockfile` is run
**without** the `!@tentacle/mobile` filter. The page imports `apps/mobile/src/*`,
which needs `apps/mobile/node_modules`. Running it changes no tracked file.)

## Implementation

*— claude-opus-5-5, 2026-12-10*

**APPROVED** (owner delegated the details; no AGENTS §7 trust rule is touched).

### Load-bearing assumption

**Every change to a value that `view()` reads is followed by an `emit()` before the
page needs to see it.** If so, `view()` can return one cached snapshot that `emit()`
throws away, and the page never shows a stale view. Verified:

- `transcript`: `put` → `emit` (`web-session.ts:280-283`). Sub-agent rows `:314-316`.
  Title `:318-320`. Compose / giveBack / notice `:307-312`, `:435-436`, `:530-541`,
  `:565-566`. Link `:292-299`.
- Asks: `asks.subscribe(emit)` (`:244`).
- Chips: `:398-399`, `:413-414`. In an upload's `.then` / `.catch` (`:369-376`),
  `.finally` emits next (`:378-381`). `send`'s `chips` / `notice` changes are
  followed by `emit` at `:525`, and `giveChipsBack` (in `.catch`) by `.finally` →
  `emit` (`:521-523`).
- `attachState()` reads `session.imageInput()` / `documentsInput()`
  (`:339-347`). Those read only the last handshake
  (`packages/client/src/remote-client.ts:3141-3143,3255-3256`). The handshake facts
  are written in the `initialize` result (`remote-client.ts:4213-4222`). On a
  reconnect, the client awaits that handshake (`:4412`) *before* it emits link status
  (`:4425`), and the page's `onLinkStatus` emits (`web-session.ts:292-299`). On first
  open, the handshake finishes inside `startWebSession` (`:304`), before any
  snapshot can be built.
- `close()` changes `chips` without emitting (`:577`). After close the page has left
  the `Session` screen: `close-session` drops the session (`link-driver.ts:142-144`),
  and `ended` renders `Ended` (`App.tsx:47-48`). The fix still throws away the
  snapshot there, as a belt.

### Preconditions

- `useSyncExternalStore` requires `getSnapshot` to return the same value (`Object.is`)
  between store changes. Shown empirically in the Repro: 54 renders and #185 without
  that, 1 render and no error with it, in both the production and the development
  React build.
- `Session.tsx:26` passes `session.view` itself as `getSnapshot`, so `view()` has to be
  that stable function. Nothing else calls `view()` in `apps/web/src` (the tests do).
- No AGENTS §7 invariant is touched: no protocol, persistence, broker or trust change.
  The page's single broker stays as it is (`web-session.ts:245-247`).

### Design

All of it is in `startWebSession` (`apps/web/src/web-session.ts`):

1. `let snapshot: WebSessionView | null = null;` next to `listeners`.
2. `emit` sets `snapshot = null` **first**, then calls the listeners. A listener
   (React) that reads `view()` while it is notified must get the new state, never the
   one it already has.
3. Move the object literal of `view` unchanged into
   `const build = (): WebSessionView => ({ … })`. Then
   `view: () => { if (snapshot === null) snapshot = build(); return snapshot; }`.
   Biome forbids an assignment inside an expression, so use a block body, not `??=`
   in an expression arrow.
4. `close()` sets `snapshot = null` after `chips = []` (the belt from the assumption
   above).

This copies no logic and adds no module: the view is still built in one place and
only memoised. `App.tsx`, `Session.tsx` and `link-driver.ts` stay unchanged.

#### Orchestrator decisions

- **D1: cache in `web-session.ts`, not in the component** (recommended, taken). A
  `useMemo` / ref cache in `Session.tsx` would be logic in a component (AGENTS §7
  "components only render"). It would also leave `WebSession.view` a trap for the
  next subscriber.
- **D2: test at two levels** (taken). T1 pins the identity contract on the real
  daemon. T2 pins the owner's observable (no uncaught React error, a bounded number
  of renders) on a real react-dom 19 root.
- **D3: no render-crash fallback screen in this fix** (taken). A root
  `onUncaughtError` → «something went wrong · Start again» screen would turn any
  future render crash into a message instead of a blank page. But it is new UI, and
  the owner's style rules require mockups and a choice before UI. So it is left as a
  candidate follow-up; the executor proposes it in Review, not as a TODO edit.

### Files

1. `apps/web/src/web-session.ts`: the snapshot cache (Design 1-4).
2. `apps/web/test/web-session.test.ts`: T1.
3. `apps/web/test/session-snapshot-react.test.ts` (new): T2, plus the minimal fake
   container from the Repro, kept inside this test file.
4. `changelog.d/web-blank-after-pair.fixed.md`:
   `- **The web page no longer goes blank once a browser is connected.** After the phone confirmed «Connect a browser», web.tentacle.so rendered an empty page instead of the chat; it now opens the conversation.`

### Failure modes

- **Stale view** (a change without an emit): ruled out by the load-bearing
  assumption, with every write site cited. The reconnect path re-reads capabilities
  before its emit. Pinned by T1(c).
- **Invalidate after notifying** (order bug): a listener would read the old snapshot,
  and React would then miss the last change until the next emit. Pinned by T1(c): the
  snapshot read *inside* the last notification must show the finished turn.
- **First read before any emit:** built lazily on the first `view()`. Same content as
  today.
- **Disconnect / ended:** `link` changes emit (`:292-299`). After `close()` the
  snapshot is dropped and the screen is gone.
- **Version skew deployed vs daemon:** not this bug. An `initialize` refusal shows
  «ended» (`:323-326`). The post-merge redeploy (Context) aligns them.
- **Silent drop:** none. The cache holds no data of its own: it is the same object
  `view()` returned before, kept until the next emit.

### Tests

Red first on the current code, then green. Iterate with
`bun test apps/web/test/web-session.test.ts apps/web/test/session-snapshot-react.test.ts`.

- **T1** (`web-session.test.ts`, real daemon, same setup as its first test:
  `serveHost([[text("hello"), done]])`, `phoneOn`, `startWebSession`):
  - (a) `const a = web.view(); expect(web.view()).toBe(a);`. **Red today**: `view()`
    returns a new object every call.
  - (b) Subscribe a listener that pushes `web.view()` into `seen` on each
    notification, then `web.send("hi")`, then
    `await until(() => lastAssistant(web) === "hello" && web.view().transcript.turn === null)`.
    Expect a new object (`not.toBe(a)`) that is itself stable
    (`expect(web.view()).toBe(web.view())`).
  - (c) The last entry of `seen` has `transcript.turn === null` and the `hello`
    assistant row: the snapshot read inside the notification is fresh.
  - **Mutation checks** (§9, report in Execution): (i) remove the invalidation from
    `emit` → (b) fails, because the view stays at `a`. (ii) Move `snapshot = null`
    after the listener loop → (c) fails, because the listener reads a stale snapshot.
- **T2** (`session-snapshot-react.test.ts`, the Repro made permanent): mount a
  react-dom 19 root on the fake container with
  `function Probe() { useSyncExternalStore(web.subscribe, web.view); renders++; return null; }`
  and `onUncaughtError` recording errors. Wait with `until` for the first render and
  never with a fixed sleep (§9). Then `web.send("hi")` and wait until the turn ends.
  Assert **no uncaught error** and `renders` ≤ 10: one per notification plus React's
  own; today it is 54 and stops only on #185. **Red today** with "Maximum update depth
  exceeded" (`bun test` runs the development build). `root.unmount()` and
  `web.close()` in a `finally`. Keep the fake-DOM globals (`window`,
  `HTMLIFrameElement`) inside the test and restore them afterwards: the parallel gate
  gives each file a fresh global (§6), but restoring keeps the file self-contained.

Before reporting done: `bun run check` (typecheck → lint → test), against the clean
lint baseline.

## Execution

*— claude-opus-5-5, 2026-12-10*

**Load-bearing check re-run: holds.** Every write to a value `view()` reads is
followed by `emit` at the cited `web-session.ts` sites. The asks store's `rows`
writes call `changed()` (`web-asks.ts:68-69,74-75`), and `changed()` is wired to
`emit` (`web-session.ts:250`).

**Repro on the base (`4b0f1126`), before any edit:** the same as Context.
`view() === view(): false`, then 54 renders + #185 (production), and 54 renders +
"Maximum update depth exceeded" (development). **On the fix, the same script,
uncached arm** (`session.view` passed straight in, as `Session.tsx` does):

```
view() === view(): true
NODE_ENV: production renders: 1
errors: none
view() === view(): true
NODE_ENV: development renders: 1
errors: none
```

**As built (Design 1-4, no drift in production code):**
`apps/web/src/web-session.ts`. `let snapshot` + the invalidation at the top of
`emit` (`:243-247`). `const build` = the old literal, unchanged
(`:457-473`). `view` is the block-body memo (`:476-479`). `close()` drops the
snapshot (`:589`).

**Tests, red first:**
- T1 (`apps/web/test/web-session.test.ts:209-252`): red on the base at (a), `:227`
  (`expect(web.view()).toBe(a)`), green after.
- T2 (`apps/web/test/session-snapshot-react.test.ts`, new): red on the base at
  `:115` with "Maximum update depth exceeded" in `errors`, green after.

**Drift in the tests (both found by running them):**
1. **T1(c) as planned was vacuous against mutation (ii).** The plan's (c) read the
   last `seen` entry after the turn. With one listener that reads `view()` inside
   every notification, a null *after* the loop still runs before the next emit, so
   no stale read ever happens: 7/7 green under (ii). A stale read needs a `view()`
   between two emits (React's render), then an emit whose listener reads. Added
   (c, sync) instead: cache `a`, `send("hi")` (it emits synchronously), then
   `seen[0]` must not be `a` and `web.view()` must be the last `seen`. The plan's
   end-of-turn (c) is kept.
2. **T2 runs every React step inside `act`** (`IS_REACT_ACT_ENVIRONMENT`, restored
   with the other globals). The plan's version (real Scheduler, `until` on the first
   render) left React's passive-effect callback on the Scheduler after the test. That
   callback reads `window.event`, so once `afterEach` restored `window` it threw
   `ReferenceError: window is not defined` in the *next* file of a serial run.
   Leaving `window` set instead is not safe: `packages/agent/src/agent-defs.ts` and
   `packages/cli/src/connect.ts` check `typeof window`. Under `act`, store updates
   are flushed at the end of each step, so `renders` counts flushes, not
   notifications. The bound (≤ 10) and the no-error assertion still pin the bug (M0
   below). `act` rethrows a render error, so the test records it in `errors`.

**Mutations (§9), each reverted after:**

| Mutation | Result |
|---|---|
| M0: `view` returns `build()` every call (the bug) | T2 red `:115` "Maximum update depth exceeded"; T1 red `:227` |
| M1 / (i): no `snapshot = null` in `emit` | T1 red at `:236` (view stuck at `a`; before drift 1, the `until` at `:240` timed out). The 4 older tests in the file go red too |
| M2 / (ii): `snapshot = null` after the listener loop | T1 red `:236` (`seen[0]` is the stale `a`). Plan's (c) alone: green (drift 1). T2: green (`act` batches) |

**Checks run here:** `bun test apps/web/test/web-session.test.ts
apps/web/test/session-snapshot-react.test.ts` → 7 pass, 0 fail.
`bunx tsc -p apps/web --noEmit` → clean (its include covers `test/`). `bunx biome
check` on the 3 changed files → clean. The full gate is the orchestrator's script.

**D3 follow-up (proposal for Review, not a TODO edit):** a root `onUncaughtError` →
«something went wrong · Start again» screen, so any future render crash shows a
message, not a blank page. It is new UI, so it needs mockups first.

**Not verified here:** the deployed bundle. After merge: `bun run web:build`, deploy,
and check that `https://web.tentacle.so/BUILD-SHA256` matches (Context).

## Review

*— claude-opus-5-5, 2026-12-10* (fresh context; same model family as the planner, different from the deepseek executor)

**Verdict: APPROVE.** No HIGH/MEDIUM findings.

**Gate:** `bun run test` 26724 pass · 24 skip · 0 fail (1874 files); `bun run lint` clean
(3555 files); `bun run typecheck` clean. Touched files: 7 pass / 0 fail.

**Mutations (§9), tree restored byte-identical (`git status` empty):**
1. `view` → `build()` per call (= main's behaviour): T2 red with "Maximum update depth
   exceeded", T1 red. This is the red-before-green on the base code.
2. `snapshot = null` moved after the listener loop: T1 red (`seen[0]` is `a`).
3. No invalidation in `emit`: T1, T2 and 4 other web-session tests red.

**Premise table:** `asks.subscribe(emit)` and web-asks `changed()` on every row write — TRUE.
Every write of `transcript`/`link`/`compose`/`title`/`subagents`/`giveBack`/`notice`/`chips`
is followed by `emit` (the upload `.then`/`.catch` → `.finally` emit; `giveChipsBack` →
`send`'s `.finally` emit) — TRUE. Reconnect: `handshake` awaited before `emitStatus`
(`remote-client.ts:4412-4425`) — TRUE. `end()`/`ended` are not read by `view` — TRUE.

**Attacks tried:** a write site without an emit (none found); a listener reading a stale
snapshot during notification (pinned by mutation 2); `build()` re-entering `emit` (it
calls only pure readers: `asks.rows`, `composeView`, `attachState`); capabilities changing
on reconnect without an emit (handshake precedes the link-up emit). Privacy grep on the
added lines: no IP, user, host or key path.

**Not verified:** the deployed bundle (post-merge `web:build` + deploy, per Context). No
mobile e2e run: the diff touches only `apps/web`.

**Executor:** stayed inside the plan's four files, tests match the planned T1/T2, mutations
reproduce as claimed.
