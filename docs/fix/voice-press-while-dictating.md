# fix/voice-press-while-dictating — A double Ctrl+R while dictating must cancel the dictation first

> **Status:** execution
> **Branch:** `fix/voice-press-while-dictating`
> **Size:** S · **Blast:** contained · **Suited:** ergo
> **Changelog:** `changelog.d/voice-press-while-dictating.fixed.md` — user-visible fix, one bullet. Never edit `CHANGELOG.md` itself.

## Context

*— ergo, 2026-12-22*

Owner bug, seen live on the M1 (2026-12-21, `voice.language: "it"`, Apple
engine; photo `.tentacle/tmp/m1-voice-bug/owner-screen.jpg`): after pressing
Ctrl+R twice while a plain dictation had been listening 33 s, the screen shows
`Warning · voice helper rejected a request (protocol bug)` together with a
dictation bar stuck on `● listening 0:33 [it]`.

Trigger: the two presses arrive in ONE stdin chunk (a fast double tap, or a
terminal that coalesces them) while `voice.model.phase` is `listening`. The TUI
turns the mode on WITHOUT cancelling the dictation (`start(1) · duplex ·
listen(1)`, below). *Corrected in the fix round:* the real helper does **not**
reject that `listen` (see «Fix round»); it overwrites its one session. What is
proven is the orphan: while the mode is on every helper line goes to the
adapter (`useVoice.ts`, the stdout loop), so the V1 dictation freezes on
`● listening`, and it survives the mode's end. Ctrl+R or Enter on that orphan
sends `stop(1)` for a session the helper already closed, and the real helper
answers `bad_request` "stop for an unknown dictation" — the owner's warning
text. Which exact keys the owner pressed after the double press is not known.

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
adapter both drive helper session id 1. *(Corrected in the fix round: the
original text here said the real helper rejects the `listen`; it does not.
The `bad_request` comes later, from the orphan's `stop`; see «Fix round».)*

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
   `● listening`. *(Fix round: the fake's invented `listen` rejection is
   replaced by an opt-in copy of the real helper's session machine.)*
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
`● voice · listening` bar is a different string). *(Fix round: the frame
assertions now run against a fake that copies the real helper's session rules,
not an invented rejection.)* Mutation check: revert the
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
     guard that answered `listen` during a live dictation with `bad_request`.
     *(Fix round: that rule does not exist in the real helper; the guard is
     gone.)*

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

### Fix round

*— claude-opus-5-5, 2026-12-22*

Answers Review findings 1–2. Finding 3, the owner's live use, is still open.

**What is proven (real helper binary, this worktree, `bun run voice:build`).**
The helper was fed only lines that cannot open the microphone: never a `start`
or `listen` that decodes. Script:
`.tentacle/tmp/voice-press-while-dictating/helper-probe.ts`. The `bad_request`
list from the source (`Protocol.swift:99-159`, `TentacleVoice.swift:400-410,471`)
is complete: decode failures, a line over 64 KiB, `speak` with no open
listen, and `stop` for an unknown id. `Speaker`'s "no voice for …" goes out as
`tts_failed` (`Speaker.swift:209`), not `bad_request`. Real answers:

```
speak with no listen (it)  -> {"t":"error","code":"bad_request","message":"speak without an open listen"} + {"t":"spoken","seq":1}
stop 1 with no session     -> {"t":"error","id":1,"code":"bad_request","message":"stop for an unknown dictation"}
cancel / unlisten / hush / duplex auto|half (no session) -> (nothing)
duplex full                -> bad_request "duplex without a mode (auto|half)"
speak lang auto|null       -> bad_request "speak without a language (it|en)"
start without lang         -> bad_request "start without a language"
listen without mode        -> bad_request "listen without mode continuous"
listen lang xx             -> bad_request "listen without a language"
{"t":"bogus","id":1}       -> bad_request "unknown command bogus"
not JSON / over 64 KiB     -> bad_request "line is not JSON" / "line over 64 KiB"
```

Every line the TUI builds is well formed (`voice-protocol.ts:129-160`; `speak`
is always `it|en` through `spokenLang`). So a real `bad_request` from this TUI
can only be a `stop` for a session the helper no longer holds, or a `speak` with
no listen open.

**What is inferred (the steps that need a live listen, not run on this Mac).**
In the code, `start` and `listen` are one case that overwrites `session`
(`TentacleVoice.swift:437-459`), `unlisten` closes it (`:425-433`), and `stop`
checks the id (`:470-472`). These rules were copied into a fake helper and
driven through the real `App` (`sim.ts` + `scenarios*.ts` in the same folder).
On the pre-fix code:

```
Ctrl+R            -> start(1)              <- listening(1)
Ctrl+R Ctrl+R     -> duplex auto, listen(1) <- route, listening(1)   (no cancel)
Ctrl+R (mode off) -> hush, unlisten(1)     frame: "● listening 0:33 [it]" (orphan)
Ctrl+R or Enter   -> stop(1)               <- error id 1 bad_request "stop for an unknown dictation"
                                              frame: "Warning · voice helper rejected a request (protocol bug)"
```

That is the owner's warning, word for word. With the mode on, a spoken take and
a spoken reply (`stop`, `final`, `speak` ×2) gave no error. The photo shows the
warning AND a `● listening 0:33 [it]` bar. The sequence above clears the bar
when the error lands. So the photo matches a later dictation, or a key order
not reproduced here. **The owner's exact key sequence is not known.**
What is proven is the class: a dictation not cancelled when the mode turns on
becomes an orphan, and its next `stop` is rejected.

**A second path to the same orphan (fixed).** On the fixed tree, the direct
conversation key (`voice.conversationKey`, `layer-voice.ts:50-53`) still turned
the mode on with no `cancel` (fake run: `start(1) · duplex · listen(1)`). The
same holds for `/voice` typed while a dictation is transcribing. Both call
`toggleConversation` directly.

**Changes.**
- `packages/tui/src/voice-session.ts`: `dictationLive(phase)` (pure). The
  `bad_request` notice now carries the helper's message, e.g. `voice helper
  rejected a request: stop for an unknown dictation`, or `voice helper rejected
  a request` when the message is empty.
- `packages/tui/src/useVoice.ts` (`toggleConversation`): when it turns the mode
  ON with a ready child, a live dictation is cancelled first, whatever key
  asked. The `upgrade` path's own `voice.cancel()` runs first, so this second
  check finds the phase idle and sends nothing (one `cancel` on the wire, seen
  in the fake run). A dictation in `transcribing` loses its pending transcript,
  as `upgrade` already did.
- `packages/tui/test/voice-app.test.tsx`: `rejectListenWhileDictating` is gone.
  The opt-in `realSessions` fake copies the Swift session rules: overwrite on
  `start`/`listen`, silent `cancel`/`unlisten`, `bad_request` for a `stop` of an
  unknown id. The double-press test keeps the order assertion
  (`cancel` < `duplex`, `listen`). It also turns the mode off and asserts no
  orphan `● listening`, then presses Ctrl+R and asserts no `rejected a request`
  and no `stop(1)`. New test: the direct conversation key while dictating
  cancels first.
- `packages/tui/test/voice-session.test.ts`: the `bad_request` notice text.
- `changelog.d/voice-press-while-dictating.fixed.md` reworded. It no longer
  claims the helper rejected the `listen`.

**Red before green.**
- Notice tests on the old `errorNotice`: `Received: "voice helper rejected a
  request (protocol bug)"` (2 fail).
- Direct-key test on the old `useVoice`: `Expected: > -1, Received: -1`
  (no `cancel`).
- Double-press test with `voice-press.ts` reset to `26c45e36d~1`: red on the
  order (`Received: -1`). In a scratch copy without the order assertions it was
  red on the real property: `Expected to not contain: "● listening"`, the
  orphan strip after the mode's end.
- After the fix: `voice-app` + `voice-session` + `voice-press` +
  `voice-conversation-app` + `voice-journey`: `87 pass, 0 fail`.


### Review — round 2

*— claude-opus-5-5, 2026-12-22 (fresh context; the SAME model as the fix round's author — shared blind spots possible)*

**Verdict: APPROVE.** Findings 1 and 2 from round 1 are fixed, and every claim
about the helper that was checked holds against the real binary. Finding 3 (the
owner's live use) is still open: the task stays in `execution` until it is
recorded. The reviewer cannot do it, because it needs a live microphone.

**Round-1 findings**
1. Fixed. Context is now split into "proven" and "inferred". The owner's exact
   key sequence is called unknown, and the class (an orphan dictation, whose
   `stop` is rejected) is what gets proven.
2. Fixed. `rejectListenWhileDictating` is gone. `realSessions`
   (`voice-app.test.tsx:51-88`) matches the Swift session rules in
   `TentacleVoice.swift:425-433` (unlisten), `:437-459` (start/listen overwrite;
   `Capture.start` with the engine already running does not throw,
   `Capture.swift:171-181`), `:470-472` (stop of an unknown id) and `:532-540`
   (cancel).
3. Open (live use).

**Real helper, re-run** (`dist/tentacle-voice`, built 2026-12-22 01:02; last
`native/` change 2026-12-18; same mic-free lines, no `start`/`listen` that
decodes). All 16 answers match the Fix round's table, byte for byte, including
`{"t":"error","id":1,"code":"bad_request","message":"stop for an unknown dictation"}`
and silence for `cancel`/`unlisten`/`hush`/`duplex auto|half`.
`Speaker.swift:283` builds a `HelperError.badRequest("no voice …")`, but
`onSynthDone` sends it as `tts_failed` (`Speaker.swift:205-209`): TRUE.

**Notice, end to end.** I scratch-reverted both fixes and kept the `realSessions`
fake. The App frame then showed
`voice helper rejected a request: stop for an unknown dictation`, so the helper's
message reaches the screen. The unit tests pin the text and the empty-message
form.

**Red on main** (temp worktree from `main` with the three test files copied in):
`72 pass, 5 fail`. The 5 are the double press and the direct key
(`Received: -1`), `foldPress` (`"conversationToggle"`), and the two notice tests
(`"… (protocol bug)"`).

**Mutations** (each reverted; `git status` empty afterwards):
- Drop the `dictationLive` cancel in `useVoice.ts:305`: the direct-key test fails.
- Old `errorNotice`: the notice test fails.
- Both fixes reverted, order asserts removed: both App tests fail on the orphan
  `● listening`. With the strip assert also removed, they fail on
  `rejected a request`.
- Only `voice-press.ts` reverted: the App test stays GREEN, because the
  `useVoice` cancel covers it. Only the pure `foldPress` test catches this. That
  is acceptable defence in depth.

**Gate** (`bun run check`, tip `9031699eb`): exit 0. Typecheck OK. Lint
`Checked 3922 files … No fixes applied.` Tests `30360 pass, 29 skip, 0 fail`,
`Ran 30389 tests across 2082 files`.

**Attacks tried**
- Can a `start`/`listen` overwrite throw, which would give a different
  symptom? No. `Capture.start` skips `bringUp` when the engine is running.
- A second cancel on the upgrade path? No. The fake run shows one `cancel`, and
  `toggleConversation` sees the phase as idle.
- The mode-off branch of `toggleConversation` (`useVoice.ts:296-299`) is
  untouched. The no-child branch cannot have a live dictation.

**Nits (non-blocking)**
- "Every line the TUI builds is well formed" leaves out the helper's 64 KiB
  line cap. I did not check whether `speak` text is bounded. A very long spoken
  sentence would still raise `bad_request "line over 64 KiB"`, and the notice now
  names it.
- The decision "cancel if live" sits in the hook, not in a pure module. It is
  one line over the pure `dictationLive`, so it is tolerable.

**What holds:** the tree is clean. There are no trailers on `main..HEAD`. The
changelog fragment no longer claims the helper rejected `listen`.

**Executor behaviour:** it answered the findings with evidence (a mic-free
helper probe, a fake built from the Swift source). It labelled what was inferred
and did not claim to know the owner's keys. It found and fixed a second path
(the direct key and `/voice`).
