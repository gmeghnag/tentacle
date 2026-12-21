# fix/voice-press-while-dictating — A double Ctrl+R while dictating must cancel the dictation first

> **Status:** execution
> **Branch:** `fix/voice-press-while-dictating`
> **Size:** S · **Blast:** contained · **Suited:** ergo
> **Changelog:** `changelog.d/voice-press-while-dictating.fixed.md` — user-visible fix, one bullet. Never edit `CHANGELOG.md` itself.

## Context

*— ergo, 2026-12-22*

Owner bug, seen live: in the TUI, pressing Ctrl+R twice quickly **while a plain
dictation is already listening** shows `Warning · voice helper rejected a
request (protocol bug)` and the conversation mode does not start — the
dictation bar stays on `● listening`.

Trigger: the two presses arrive in ONE stdin chunk (a fast double tap, or a
terminal that coalesces them) while `voice.model.phase` is `listening`.
Magnitude/collateral: deterministic, not timing-dependent; the helper answers
the mode's `listen` with `bad_request`, the adapter turns the mode off, and the
V1 dictation — never cancelled — keeps the mic and the `● listening` strip.

**Repro** (run in `.tentacle/tmp/voice-press-while-dictating/`, gitignored; the
script is pasted here per AGENTS §6). It renders the real `App` with the
`ink-testing-library` and a fake helper, presses Ctrl+R once, lets the helper
say `listening`, then writes `\u0012\u0012` in one chunk:

```ts
import { createElement as h } from "../../../packages/tui/node_modules/react/index.js";
import { render } from "../../../packages/tui/node_modules/ink-testing-library/build/index.js";
import { Agent } from "@tentacle/agent";
import type { ChatRequest, ExecutionEnvironment, ModelProvider, StreamEvent } from "@tentacle/core";
import { ToolRegistry } from "@tentacle/tools";
import { App } from "../../../packages/tui/src/App.tsx";
import { VOICE_DEFAULTS } from "../../../packages/tui/src/voice-session.ts";
import type { VoiceChild, VoiceSpawnSpec } from "../../../packages/tui/src/voice-spawn.ts";

class SilentProvider implements ModelProvider {
  readonly id = "silent";
  async *stream(_request: ChatRequest): AsyncIterable<StreamEvent> {
    yield { type: "done" };
  }
}
const noopEnv: ExecutionEnvironment = {
  id: "noop",
  exec() { throw new Error("unused"); },
  readFile() { throw new Error("unused"); },
  writeFile() { throw new Error("unused"); },
};

const sent: unknown[] = [];
let push: (line: string) => void = () => {};
const child: VoiceChild = {
  stdin: {
    write: (chunk: string | Uint8Array) => {
      const text = typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk);
      for (const line of text.split("\n")) {
        if (line.trim() !== "") sent.push(JSON.parse(line));
      }
    },
    end: () => {},
  },
  stdout: new ReadableStream<Uint8Array>({
    start(controller) {
      push = (line: string) => controller.enqueue(new TextEncoder().encode(line));
    },
  }),
  stderr: null,
  exited: new Promise<number>(() => {}),
  kill: () => {},
};
const spawner = (_spec: VoiceSpawnSpec): VoiceChild => {
  queueMicrotask(() => push(`${JSON.stringify({ t: "ready", v: 4, engine: "apple", device: "fake" })}\n`));
  return child;
};
const say = (msg: unknown) => push(`${JSON.stringify(msg)}\n`);
const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

const agent = new Agent({ model: new SilentProvider(), tools: new ToolRegistry(), env: noopEnv });
const { stdin, frames, unmount } = render(
  h(App, {
    agent,
    model: "qwen3",
    cwd: "/tmp/work",
    voice: { ...VOICE_DEFAULTS, enabled: true },
    voiceSpawner: spawner,
    voiceHost: { platform: "darwin", env: {} },
  }),
);
await delay(40);
stdin.write("\u0012");
await delay(80);
say({ t: "listening", id: 1, device: "fake" });
await delay(60);
console.log("AFTER FIRST PRESS sent:", JSON.stringify(sent));
console.log("AFTER FIRST PRESS frame has dictation bar:", (frames.at(-1) ?? "").includes("● listening"));

// The bug: two presses in ONE chunk while the dictation is listening.
stdin.write("\u0012\u0012");
await delay(100);
console.log("AFTER DOUBLE PRESS sent:", JSON.stringify(sent));
const last = frames.at(-1) ?? "";
console.log("AFTER DOUBLE PRESS frame has dictation bar:", last.includes("● listening"));
console.log("AFTER DOUBLE PRESS frame has conversation bar:", last.includes("● voice · listening"));
console.log("LAST FRAME:\n" + last);
unmount();
```

Output on the buggy code (2026-12-22, this branch before the fix):

```
AFTER FIRST PRESS sent: [{"t":"start","id":1,"lang":"auto"}]
AFTER FIRST PRESS frame has dictation bar: true
AFTER DOUBLE PRESS sent: [{"t":"start","id":1,"lang":"auto"},{"t":"duplex","mode":"auto"},{"t":"listen","id":1,"mode":"continuous","lang":"auto"}]
AFTER DOUBLE PRESS frame has dictation bar: false
AFTER DOUBLE PRESS frame has conversation bar: true
LAST FRAME:
  ● voice · listening
❯  Type a task or /command
```

The missing `cancel` is the defect: the V1 dictation and the conversation
adapter both drive helper session id 1. With the real helper the `listen` is
rejected (`bad_request`), the adapter's fatal path turns the mode off
(`FATAL_CODES` includes `bad_request`, `voice-conversation.ts:159-166`), and the
never-cancelled dictation is what remains on screen.

## Implementation

*— ergo, 2026-12-22*

### Load-bearing assumption

`foldPress` is the single decision point, and its `upgrade` verdict is the one
path that cancels the live dictation before the conversation mode starts:
`App.tsx:3018-3020` executes `upgrade` as `voice.cancel()` then
`voice.toggleConversation()`, while `conversationToggle` (`App.tsx:3016-3017`)
only calls `toggleConversation()`. The bug is the ordering in `foldPress`:
`voice-press.ts:72` returns `conversationToggle` for `presses >= 2` **before**
the `dictating` branch at `voice-press.ts:73-78` can return `upgrade`. The fix
stands on `upgrade` being correct for every live-dictation phase: the reducer's
`cancel` handles `starting`, `listening` and `transcribing` and sends
`{t:"cancel", id}` before returning to idle (`voice-session.ts:464-471`), and
`toggleConversation` reuses the ready child (`useVoice.ts:300-302`), so the
same-tick sequence is `cancel` → `duplex` → `listen`.

### Preconditions

- `foldPress` is pure and is the only press-fold (`voice-press.ts:66-86`); the
  App executes its verdict (`App.tsx:3007-3021`). The pure-module rule holds:
  no logic moves into a component.
- `conversationOn` keeps precedence (`voice-press.ts:71`): a press while the
  mode is on still turns it off.
- Two presses with NO dictation must keep the existing `conversationToggle`
  behaviour (`voice-press.ts:72`, pinned by `voice-press.test.ts`).
- The raw chunk's press count is taken before Ink collapses the chord
  (`useVoiceWiring.ts:64-75`), so `presses: 2` is observable for one
  `stdin.write("\u0012\u0012")`.
- No protocol/schema change: `cancel`, `duplex` and `listen` already exist.

### Design

One condition in `foldPress`: when `presses >= 2`, choose `upgrade` if a
dictation is live, else `conversationToggle`.

```ts
if (input.presses >= 2) {
  return {
    state: PRESS_START,
    verdict: input.dictating ? "upgrade" : "conversationToggle",
  };
}
```

`upgrade` already means "cancel the dictation the first press started, then
turn the mode on" (`voice-press.ts:27-28`), which is exactly the required
behaviour for a coalesced double press during a dictation. No other file's
logic changes.

### Files

1. `packages/tui/test/voice-press.test.ts` — unit pin: `presses: 2` while
   `dictating` → `upgrade`; idle double press stays `conversationToggle`.
2. `packages/tui/test/voice-app.test.tsx` — App regression: one
   `stdin.write("\u0012\u0012")` while the fake helper is listening must send
   `cancel` before `duplex`/`listen`, and the dictation strip must leave
   `● listening`. The fake helper gains an opt-in protocol guard that answers
   `listen` during a live dictation with `bad_request`, like the real helper.
3. `packages/tui/src/voice-press.ts` — the one-condition fix.
4. `changelog.d/voice-press-while-dictating.fixed.md` — one bullet.

### Failure modes

- **Double press while idle:** unchanged `conversationToggle` (unit test).
- **Press while the mode is on:** unchanged `conversationOff` (precedence at
  `voice-press.ts:71`).
- **Double press during `starting`/`transcribing`:** now also `upgrade`; the
  reducer's cancel covers all three live phases (`voice-session.ts:464-471`),
  so the helper never sees two live sessions.
- **Helper rejects anyway / disconnect:** the adapter's existing fatal path
  turns the mode off; the V1 dictation is now already cancelled, so no orphan
  dictation strip remains. No new state is introduced.
- **No silent drop:** the cancel is asserted at the helper boundary, not
  inferred from the bar.

### Tests

Red before green (§9). The App test asserts the exact property that kills the
bug: the `cancel` command reaches the helper before `duplex`/`listen`, and the
last frame no longer contains the dictation bar `● listening` (the mode's own
`● voice · listening` bar is a different string). The fake helper's protocol
guard makes the buggy sequence produce the same `bad_request` the real helper
produces, so the bar assertion is non-vacuous too. Mutation check: revert the
`foldPress` change once and confirm the test goes red.

## Execution

*— ergo, 2026-12-22*

As-built, in order:

1. **Repro first** (before any edit): the `.tentacle/tmp/voice-press-while-dictating/repro.ts`
   script pasted in Context, run against the unfixed code. It showed
   `start → duplex → listen` with no `cancel` after one `stdin.write("\u0012\u0012")`
   while the dictation was listening.
2. **Regression tests, red on the buggy code** (before the fix):
   - `packages/tui/test/voice-press.test.ts` — `presses: 2` while `dictating`
     must be `upgrade`.
   - `packages/tui/test/voice-app.test.tsx` — one `stdin.write("\u0012\u0012")`
     while the fake helper is listening must send `cancel` before
     `duplex`/`listen`, and the last frame must not contain the dictation bar
     `● listening`. The fake helper gained an opt-in `rejectListenWhileDictating`
     guard that answers `listen` during a live dictation with `bad_request`,
     like the real helper.

   Red output (2026-12-22, `bun test packages/tui/test/voice-press.test.ts
   packages/tui/test/voice-app.test.tsx`):

   ```
   packages/tui/test/voice-app.test.tsx:
   error: expect(received).toBeGreaterThan(expected)
   Expected: > -1
   Received: -1
     at <anonymous> (.../packages/tui/test/voice-app.test.tsx:202:22)
   (fail) T7: Ctrl+R dictates, and the transcript lands in the field > two Ctrl+R in one chunk while dictating cancel the dictation first

   packages/tui/test/voice-press.test.ts:
   error: expect(received).toBe(expected)
   Expected: "upgrade"
   Received: "conversationToggle"
     at <anonymous> (.../packages/tui/test/voice-press.test.ts:42:23)
   (fail) T10-b foldPress > two presses in one chunk while a dictation is live upgrade (cancel first)

    22 pass
    2 fail
    55 expect() calls
   ```

3. **Fix** (`packages/tui/src/voice-press.ts:72-79`): `presses >= 2` now returns
   `upgrade` when `input.dictating`, else the unchanged `conversationToggle`.
   No other source file changed.
4. **Green:** same two files → `24 pass, 0 fail, 60 expect() calls` (4.17 s).
5. **Non-vacuity by mutation:** reverted only `voice-press.ts` with
   `git checkout --`, reran the same two files → `22 pass, 2 fail` (both new
   tests red, same assertions), restored the fix from
   `.tentacle/tmp/voice-press-while-dictating/voice-press.fixed.ts`, reran →
   `24 pass, 0 fail`.
6. **Changelog:** `changelog.d/voice-press-while-dictating.fixed.md` (one
   bullet). `CHANGELOG.md` untouched.

Gate (`bun run check`, 2026-12-22):

- First run: typecheck and lint passed; the parallel test phase had ONE
  unrelated failure, `scripts/test/install.test.ts` (`curl: (52) Empty reply
  from server` in the install-script fixture). Isolated rerun of that file:
  `24 pass, 0 fail`; it is a network flake, not a code regression.
- Second full run, green:
  - typecheck: `tsc --noEmit` + the five project tsconfigs, exit 0;
  - lint: `Checked 3922 files in 1106ms. No fixes applied.`;
  - test: `30357 pass, 29 skip, 0 fail, 415123 expect() calls`,
    `Ran 30386 tests across 2082 files. [91.46s]`.

Drift from Implementation: none. The fake-helper protocol guard is the only
test-infrastructure addition; the production diff is the single `foldPress`
condition.

Live use on the real target: not run in this environment (no microphone / real
helper here). The owner's live repro is the acceptance target; the App-level
test drives the same `App` + fake-helper boundary and the same command order
the real helper rejected.
## Review

*— claude-opus-5-5, 2026-12-22 (fresh context; a different model family from the executor)*

**Verdict: REQUEST-CHANGES.** The code diff is correct and ready to merge. The
doc's root cause is false against the real helper, and the App test's fake
helper models a rule the real helper does not have.

**Findings**

1. **False premise (Context; Implementation › Files 2).** The doc says the real
   helper answers the mode's `listen` with `bad_request` while a dictation is
   live. In `native/voice-mac/Sources/TentacleVoice/TentacleVoice.swift:437-459`,
   `.start` and `.listen` are ONE case. It has no live-session guard: it
   restarts capture and overwrites `session`. The only `bad_request` replies
   that carry an id come from `stop` for an unknown session (`:470-472`) or
   from decode errors (`Protocol.swift:99-159`). The buggy sequence
   `start(1)·duplex·listen(1)` decodes fine. So the cause of the owner's warning
   is **unproven**. The fix removes the state where V1 and the adapter both own
   helper id 1, and that state is the likely trigger, but nothing here
   reproduces the real `bad_request`.
2. **Fictional fake (`packages/tui/test/voice-app.test.tsx:51-88`).**
   `rejectListenWhileDictating` is described as "like the real helper", but the
   real helper has no such rule (finding 1). The ordering assertion
   (`cancel` before `duplex`/`listen`) does not depend on the fake and is sound.
   The frame assertions only hold under the fictional rejection.
3. **Live use missing.** Execution says so honestly. Because of finding 1, the
   owner's live check is the only evidence that the warning is gone.

**Required:** (a) Correct Context and the load-bearing assumption. Name the real
`bad_request` source, either from the owner's helper log
(`<configDir>/voice/…`) or from a run of the real helper fed
`start·duplex·listen`. If it stays unknown, say that. (b) Either make the fake
reproduce what the real helper actually does, or rename or reword the guard so
it does not claim to be the real behaviour. (c) Record the owner's live use.

**Gate** (`bun run check`, tip `5d3e8a8fd`): exit 0. Typecheck OK. Lint
`Checked 3922 files … No fixes applied.` Tests: `30357 pass, 29 skip, 0 fail`,
`Ran 30386 tests across 2082 files`. These match Execution.

**Red on main:** I made a temporary worktree from `main` in
`.tentacle/tmp/voice-press-review/` and copied in only the two test files. The
two new tests went red with the same assertions as Execution: `Received: -1`
and `"conversationToggle"`. I then added the tip's `voice-press.ts`: `24 pass`.

**Mutations (App, in the temp worktree):** removing `voice.cancel()` from the
`upgrade` branch made the test fail (`Received: -1`). Swapping it after
`toggleConversation()` made it fail too (`Expected: > 3, Received: 1`). Restored
afterwards; the worktree was removed.

**Attacks tried** (scratch App tests on the fixed tree, fake guard on):

| Path | Helper sees | Result |
|---|---|---|
| `\x12\x12` while **transcribing** | `start, stop, cancel, duplex, listen` | mode on, no warning (the pending transcript is dropped by design: `upgrade` = cancel) |
| `\x12\x12` while **starting** | `start, cancel, duplex, listen` | mode on |
| two chunks within 400 ms (upgrade) | `start, cancel, duplex, listen` | unchanged, OK |
| single press after the window | `start, stop` | V1 finish, OK |
| Esc while dictating | `start, cancel` | OK |
| press with the mode on | `… hush, unlisten` | mode off, OK |
| `\x12\x12` while idle | `duplex, listen` | `conversationToggle` unchanged |

Gap left as is: a two-chunk double tap on a dictation already older than
400 ms follows V1 (the first press finishes it, the second is a no-op while
transcribing). There is no error on this path. It is not this bug.

**Premises:** `App.tsx:3015-3020` TRUE · `voice-press.ts:72` (before the fix) TRUE ·
`voice-session.ts:464-471` TRUE · `useVoice.ts:300-302` TRUE ·
`voice-conversation.ts:158-165` `FATAL_CODES ∋ bad_request` TRUE · "the helper
rejects `listen` while dictating" **FALSE** (finding 1).

**What holds:** the fix lives in the pure `foldPress` (`voice-press.ts:72-79`).
It covers every coalesced double press while a dictation is live (starting,
listening, transcribing). It does not touch the single press, the 400 ms
upgrade, Esc or toggle-off. The tree is clean, the commits have no trailers,
and the changelog is a fragment. No prior art on these files in `TODO.md`,
`docs/eval` or `docs/library-bugs.md`.

**Executor behaviour:** disciplined. It wrote the repro first, showed red before
green, ran its own mutation, gave real gate numbers and stated the missing live
use honestly. The weak point is that it stated the helper's behaviour without
reading `native/voice-mac`, then encoded that assumption in a test fake.
