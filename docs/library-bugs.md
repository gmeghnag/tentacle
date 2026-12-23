# Known upstream library bugs

Bugs we have hit in third-party libraries we depend on, the version we are on,
the version that fixes them, and how we work around them meanwhile. Keep this
current: when we bump a dependency past a "fixed in" line here, drop the
workaround and the entry (or move it to a "resolved" note).

Each entry must be **reproduced**, not assumed: cite the minimal repro and the
versions actually tested (not just release notes).

---

## Ink — nested `<Text inverse>` mis-measures across re-renders (block cursor bleed)

- **Library:** `ink`
- **Version in use:** `5.0.1` (peer `react@18.3.1`)
- **Affected:** all of `5.0.0`–`5.2.1`, and `6.0.0`–`6.5.0` (tested)
- **Fixed in:** `~6.6.0` (confirmed broken on `6.5.0`, fixed on `6.8.0` and
  `8.0.0`). **Every fixed version requires `react@>=19`** (`ink@6` peer is
  `react>=19.0.0`), so adopting the fix means an Ink 5→6+ **and** React 18→19
  migration.

### Symptom

A `<Text>` whose children are a string + a nested `<Text inverse>` + a string
(the classic block-cursor row) mis-measures its width when, across re-renders,
the content grows by a character while the cursor is mid-line. Yoga appears to
cache the earlier (shorter) width, so the last character wraps onto the next
row. In the TUI input box this pushed the final char onto the bordered box's
rule row, e.g. the value `Xhello` rendered as:

```
❯ Xhell
──o─────────────────────────────────────────…
```

### Repro (isolated, no app state)

Render through a re-render sequence that grows the value with the cursor
mid-line, inside a bordered box, with the cursor as a nested inverse Text:

```tsx
// steps: "h"(1) "he"(2) … "hello"(5) → "hello"(cursor 0) → "Xhello"(cursor 1)
<Box width={100} borderStyle="round" borderLeft={false} borderRight={false}>
  <Text>❯ </Text>
  <Text>{v.slice(0, c)}<Text inverse>{v[c] ?? " "}</Text>{v.slice(c + 1)}</Text>
</Box>
```

On `ink@5.0.1`–`6.5.0` the last char wraps onto the border row
(`❯ Xhell` + `──o──`); on `ink@6.8.0`/`8.0.0` it renders `❯ Xhello` cleanly.
Same code, only the Ink version changed.

### Our workaround (no upgrade)

Render the block cursor as **sibling** `<Text>` nodes in the row Box instead of
nesting an inverse `<Text>` inside the content `<Text>`:

```tsx
<Box>
  <Text color={prefixColor}>{prefix}</Text>
  {before === "" ? null : <Text>{before}</Text>}
  <Text inverse>{line[col] ?? " "}</Text>
  {after === "" ? null : <Text>{after}</Text>}
</Box>
```

Siblings in a row measure correctly and render contiguously. Keeps Ink's native
`inverse` (works even when colour is disabled, unlike a `chalk.inverse` string).

- **Code:** `packages/tui/src/components/LineInput.tsx` (cursor row).
- **Second hit (2026-10-20, `feat/client-reattach-frontends`):** a coloured
  `<Text>` added inside the StatusBar's truncated left `<Text>` on a later
  render kept the first render's width (46 cols), so
  `disconnected: the daemon rejected the credent…` truncated with half the
  line empty. Same workaround: a sibling `<Box>` (`StatusBar.tsx`, link
  indicator); pinned by `app.test.tsx` "the link status shows in the
  StatusBar…".
- **Regression test:** `packages/tui/test/app.test.tsx` →
  "a mid-line cursor reached by editing renders on one clean line" (asserts no
  char bleeds onto the border row).

### Related

- Ink 5.0.1 also does **not** surface Home/End through `useInput` (they arrive
  as `input=""` with no flag, because `parse-keypress` maps them into
  `nonAlphanumericKeys` which `use-input` blanks). `key.home`/`key.end` land in
  `ink@8` (`use-input.js`), again gated behind React 19. We bind line start/end
  to **Ctrl+A / Ctrl+E** (readline convention) instead — see
  `docs/feat/tui-input-editing.md`.
- **Known Ink gotcha (not a bug):** an empty `<Text>` measures `0×0`, so a
  per-row `<Text>` list collapses blank rows. Render blank rows as `" "`. (In
  AGENTS.md §6.)

---

## Bun / macOS — `realpathSync` of a hard link answers with a DIFFERENT name

- **Library:** `bun` (`node:fs.realpathSync` / `fs.promises.realpath`; the
  kernel behaviour is `realpath(2)` resolving an inode, not a name)
- **Version in use:** `1.4.3` (`c6da4a4d3`), macOS arm64 (tested)
- **Affected:** `1.4.3` (only version tested). `realpathSync`, `realpathSync.native`
  and `fs.promises.realpath` all answered wrongly; the async form more often in
  one sample (11/3000 vs 3/3000 for the sync forms).
- **Fixed in:** unknown

### Symptom

For a file with several names (a hard link), `realpathSync(name)` is documented
to return the canonical path of *that name*'s directory chain with the name
kept. Intermittently it instead returns **another name of the same inode** — a
path outside the directory that was asked about. Measured: 3 wrong answers in
20 000 calls for one hard link, and 47 in 4000 in a loop that creates a fresh
`/private/var/folders/…` temp tree each iteration (it depends on the tree, not
the call count alone, so a test that asked once would never see it).

Hit in `packages/exec` (`HostExecution.confineWrite`, gate on
`feat/mobile-thinking-images`): the confined write adopted that answer as its
target, so a legitimate in-root name was refused as `refusing to write outside
the workspace`, or the wrong in-root name was replaced. The test looped a
writable dir and the project, so the suite failed about once in 60 runs —
always the same test, never the same iteration.

### Repro (isolated)

```ts
import { link, mkdir, mkdtemp, realpath, writeFile } from "node:fs/promises";
import { realpathSync } from "node:fs";
let bad = 0;
for (let i = 0; i < 3000; i++) {
  const base = await mkdtemp(join(tmpdir(), "rp-"));
  const root = join(base, "workspace"), outside = join(base, "outside");
  await mkdir(root); await mkdir(outside);
  await writeFile(join(outside, "victim.txt"), "orig");
  const hl = join(root, "hl");
  await link(join(outside, "victim.txt"), hl);
  // expected: <realpath(root)>/hl
  if (realpathSync(hl) !== join(await realpath(root), "hl")) bad++;
}
console.log(bad); // 29 (2026-11-19); `fs.promises.realpath` disagrees too
```

Keeping ONE tree and calling 20 000 times also shows it (3/20 000), so it is not
the `mkdtemp` churn alone. Calling `realpathSync` on the other name first, or
opening the file, did not make it deterministic in 600 tries each.

### Our workaround (no upgrade)

Never take the kernel's answer for a several-named file: `realEntryPath`
(`packages/exec/src/host-execution.ts`) checks `lstat().nlink`, and for
`nlink > 1` resolves the **parent** (an unambiguous directory) and keeps the
last component as asked; a symlink at that component is followed by name with
`readlinkSync` (also unambiguous). A single-named file and a directory keep the
kernel's answer, which is also what canonicalises case on APFS. Pinned by
`packages/exec/test/confinement.test.ts` → "a hard link whose realpath names its
OTHER name is still the in-root name" (via the `realpath` test seam, so the
misnaming is deterministic instead of a flake).

---

## Bun test — `expect(p).rejects` spins forever on a promise that never settles

- **Library:** `bun` (test runner, `bun:test`)
- **Version in use:** `1.4.3` (`c6da4a4d3`), macOS arm64 (tested)
- **Affected:** `1.4.3` (only version tested)
- **Fixed in:** unknown

### Symptom

`await expect(p).rejects.toBe(…)` (any matcher) where `p` never settles does
not time out: the process pins a core (~100% user CPU) and `--timeout` is not
enforced, so the whole `bun test` run hangs. A plain `await new Promise(() =>
{})` in a test times out normally. Inside a larger file it can also surface as
"this test timed out", after which the NEXT test hangs the run.

Hit in `fix/daemon-compact-turn-guard`: on the buggy code a request the test
expects to be rejected is instead left parked — exactly the regression the test
exists to catch, which then hung the suite instead of failing it.

### Repro (isolated)

```ts
import { expect, test } from "bun:test";
const tick = (ms = 1) => new Promise((r) => setTimeout(r, ms));
test("parks forever", async () => {
  await expect(new Promise(() => {})).rejects.toBe(1);
});
test("after a timeout, timers still fire", async () => {
  for (let i = 0; i < 3; i++) await tick();
  expect(1).toBe(1);
});
```

`perl -e 'alarm 8; exec @ARGV' bun test --timeout 500 ./bun-timeout.test.ts`
→ killed by the alarm (`exit=142`, `real 8.03`, `user 7.96`), no test result
printed — deterministic over 2 runs (2026-10-20). Replacing the first test body
with `await new Promise(() => {})` → `(fail) parks forever [500.01ms]`,
`1 pass, 1 fail`.

### Our workaround (no upgrade)

For a promise that may stay pending on a regression, don't use `.rejects`:
race it against a short timer and assert on the outcome — the `rejection(p,
ms)` helper in `packages/daemon/test/integration.test.ts` ("compaction is
exclusive with a turn"). Existing `.rejects` on promises that always settle
are unaffected.

---

## Ink — output grid disagrees with `string-width` for single-unit and ZWJ emoji

- **Library:** `ink`
- **Version in use:** `5.0.1` (`string-width` as bundled by Ink)
- **Affected:** `5.0.1` (tested; not checked on other versions)
- **Fixed in:** unknown
- **Status:** accepted, no workaround (owner, 2026-11-05)

### Symptom

Ink's layout measures a `<Text>` with `string-width`, but its output grid
writes the text code point by code point. For an emoji that is ONE UTF-16 unit
and width 2 (`✅ ✨ ⚡`) the layout reserves 2 cells while the grid writes 1 and
pads, so the row comes out wider than its box. A joined (ZWJ) emoji
(`👨‍👩‍👧‍👦`) is split per code point, so the cells that follow are overwritten.
Surrogate-pair emoji (`🚀🔥🎉`) and CJK are fine.

### Repro (isolated, no repo code; a 30-cell row, text then `END`)

```
ascii   textWidth=6 rowWidth=30 |abcdef                     END|
cjk     textWidth=6 rowWidth=30 |日本語                     END|
astral  textWidth=6 rowWidth=30 |🚀🔥🎉                     END|
bmp     textWidth=6 rowWidth=33 |✅✨⚡                        END|
zwj     textWidth=6 rowWidth=11 |👨‍👩‍👧‍👦👨‍👩‍👧‍👦👨‍👩END‍👦|
```

In the status bar (80 columns) a cwd with such emoji gives a 86-cell row
(`✅✨⚡`) or garbles the max (`👨‍👩‍👧‍👦`).

### Our side

`packages/tui/src/cells.ts` measures and cuts in cells with `string-width` and
grapheme segmentation — correct. The mismatch is inside Ink's grid. Only text
the user controls can hit it (the cwd; a link message, a model name): pod and
container names are ASCII. No workaround (replacing the emoji in the shown
path would add code for a rare case).

---

## Bun 1.4.5 — a failed WebSocket upgrade always closes 1006 (behaviour change)

- **Library:** `bun` (`WebSocket` client)
- **Version in use:** `1.4.5`, macOS arm64 (tested)
- **Affected:** `1.4.5` (tested); `1.4.3` behaves the old way (tested)
- **Fixed in:** n/a (a behaviour change, not a crash; handled on our side)

### Symptom

Bun 1.4.3 closed an upgrade that failed before `open` with a code that said
why: a non-101 answer (401, a proxy's 502) → close 1002, a failed TLS
handshake → close 1015, a refused connect → 1006, each with a `reason`.
Bun 1.4.5 closes ALL of them 1006 with an empty `reason`. The cause moved into
the `error` event's message, which now also carries the status or the TLS why.
Our client classified by close code, so on 1.4.5 a bad token became a
retryable `unreachable` (a redial loop instead of a terminal `unauthorized`)
and a TLS trust failure lost its message and the CLI's `--ca-cert` hint.

### Repro (isolated, no repo code; `Bun.serve` answering 401, plus TLS)

```
bun 1.4.3
401 plain:   error "… failed: Expected 101 status code" -> close 1002 "Expected 101 status code"
502 plain:   error "… failed: Expected 101 status code" -> close 1002 "Expected 101 status code"
closed port: error "… failed: Failed to connect"        -> close 1006 "Failed to connect"
tls no CA:   error "… failed: TLS handshake failed"     -> close 1015 "TLS handshake failed"
bun 1.4.5
401 plain:   error "… failed: Expected 101 status code: 401" -> close 1006 ""
502 plain:   error "… failed: Expected 101 status code: 502" -> close 1006 ""
closed port: error "… failed: Failed to connect"             -> close 1006 ""
tls no CA:   error "… failed: TLS handshake failed: self signed certificate" -> close 1006 ""
```

### Our side

`upgradeFailureOf` in `packages/client/src/ws-channel.ts` maps both shapes to
the same canonical code (1002 refused / 1015 TLS / as closed), from the close
code OR the `error` message. On 1.4.5 the refusing status comes from the
message, so the classifying GET probe runs only when no status was given
(1.4.3). Pinned on both shapes with an injected socket in
`packages/client/test/ws-factory.test.ts`, and over real sockets there and in
`tls-trust.test.ts`. The other Bun WebSocket clients do not classify by close
code: k8s exec (`exec-raw.ts`) treats any pre-open close as a refusal and
re-asks over HTTP; the relay link reads only 1009, on an already-open socket
(not re-measured on 1.4.5).

## Bun / win32 — `closeOnBackpressureLimit` is ignored (frames dropped, socket kept)

Bun 1.4.5, `Bun.serve` websocket with `backpressureLimit: 256 KiB`,
`closeOnBackpressureLimit: true`, 20 KB text frames sent one per tick to a
PAUSED raw `node:net` client (no tentacle code, 3300 frames):

| | first `-1` | first `0` (drop) | max buffered | closed? | client read |
|---|---|---|---|---|---|
| macOS | chunk 40 | chunk 54 | 273 096 | yes, code 1006 at chunk 55 | 80 182 |
| win32 | chunk 11 | chunk 25 | 280 056 | never (3275 frames dropped) | 20 170 |

On win32 Bun reports backpressure (`-1`, then `0`) and caps its own queue
(memory is bounded), but never closes the socket: every frame past the limit is
dropped silently while the client stays attached (a gap; on the device route a
dropped Noise frame breaks the channel). `ws.close(1013)` / `ws.terminate()` on
the first `send() === 0` converge on both platforms (handler fires within 5 ms).

Our workaround: `WsEnd` (`packages/daemon/src/ws-server.ts`) closes with 1013 on
the first `send() === 0` and sends nothing after it.

---

## pion/interceptor — GCC freezes when feedback is older than its 250-packet send history

- **Library:** `github.com/pion/interceptor` (`pkg/gcc`, `internal/cc`)
- **Version in use / tested:** `v0.1.41` (with `pion/webrtc/v4 v4.1.6`)
- **Fixed in:** unknown (not checked upstream)

### Symptom

`gcc.SendSideBWE`'s target stops moving under heavy loss, so the encoder keeps sending its full rate. Measured on a second test Mac (docs/feat/live-video-hd.md, E4): an HD stream (20 Mbit/s ceiling) into a link cut to 4 Mbit/s held the estimate at exactly 18 784 055 bit/s for 20 s while RTCP kept arriving, and the sender kept offering 23–26 Mbit/s.

### Cause (evidence, not proof)

`internal/cc/feedback_adapter.go` keeps only the last 250 sent packets (`newFeedbackHistory(250)`, fixed, in an `internal` package). A TWCC report that refers to older packets finds no history entry, so `unpackRunLengthChunk` / `unpackStatusVectorChunk` skip the receive delta and the deltas misalign (or `errInvalidFeedback` aborts `WriteRTCP`). At 20 Mbit/s with ~1.2 kB packets, 250 packets are ~125 ms. Same rig, only the proxy queue changed: queue 150 ms (feedback later than ~125 ms) froze the estimate; queue 40 ms did not (the stream followed 4 then 1.5 Mbit/s, longest gap 604 ms). Moving our TWCC header-extension interceptor inside the NACK responder (so resends get fresh TWCC numbers) did not change the freeze.

### Repro

A pion `gcc.SendSideBWE` sender at ≥ 15 Mbit/s; a receiver whose TWCC feedback arrives > 125 ms after sending (a drop-tail queue of 150 ms on the media path is enough); cut the link to ~4 Mbit/s. `GetTargetBitrate()` stays constant.

### Our side

No fork. The sidecar caps the encoder target from the receiver's own RTCP loss reports (`lossGuard`, `native/media-sidecar/bitrate.go`) and limits resends to a share of the target (`rtxlimit.go`). Revisit when pion makes the history size configurable.

## AVAudioEngine — voice processing fails to start on a Bluetooth HFP route (macOS 27.2)

- **Library:** `AVFoundation` (`AVAudioEngine`, `AVAudioInputNode.setVoiceProcessingEnabled(true)`)
- **Version in use:** macOS 27.2. It worked on 15/11 (earlier macOS 27 build), so this looks like a regression.
- **Symptom:** with AirPods Pro as input AND output (24 kHz, HFP), `engine.start()` throws `-10875` (`kAUInitialize` on the output node), with or without a player node, with a tap or a sink node. With voice processing OFF the engine starts (24 kHz mono).
- **Repro:** a 30-line Swift probe: enable VP on the input node, connect to a sink, `engine.start()` on the Bluetooth route (scratch `vpprobe/vp.swift`, not versioned).
- **Fixed in:** unknown.
- **Our workaround:** `Capture.bringUp` runs VP OFF whenever the input is Bluetooth, and retries VP OFF when VP init fails on any route (`route{reason: vp_unavailable}`); duplex then follows `RoutePolicy` (a headset keeps full-duplex behind the speech gate; other routes drop to half-duplex). Never "no voice".

## Bun — `spawnSync` throws `epoll_ctl` EBADF/EINVAL (Linux, `bun test --parallel`)

- **Library:** Bun runtime (`Bun.spawnSync`, and `node:child_process` sync calls, which go through it)
- **Version in use / tested:** Bun 1.4.5 (GitHub `ubuntu-latest`, image 20261207.648, 4 workers). Not seen on macOS. Bun 1.5.0 not usable as a fix: it fails other tests (3/3 runs, run 51328123766).
- **Fixed in:** unknown. Upstream report: _not filed yet_ — `<link: oven-sh/bun issue, owner may file>`.

### Symptom

A `spawnSync` THROWS `EBADF: bad file descriptor, epoll_ctl`, and every later `spawnSync` in the same worker throws `EINVAL: invalid argument, epoll_ctl` (the number was reused by a non-epoll fd). It is persistent: immediate retries and retries with backoff up to seconds all fail; several test files of one worker fail in a row.

### Cause (as far as measured)

`spawnSync` runs on an isolated uSockets loop with its own epoll fd, created lazily at the first call and kept for the life of the VM (`src/jsc/SpawnSyncEventLoop.rs`). Created mid-file, it takes a just-freed fd number; something in the worker then closes that number a second time (a stale/double close — the culprit inside Bun is not identified; a snapshot file of an EARLIER test file was seen still open in the fd table). Only the closer is unknown.

### Evidence

`docs/fix/ci-epoll-linux.md` (CI runs with an fd-table dump at the fault): without a warm-up 3/6 runs faulted (run 51335516565), with the loop created in the preload 0/12 (runs 51329880960, 51333218968).

### Our side

Test-only, no product change: `scripts/test-preload.ts` calls `warmSpawnSyncLoop()` (`scripts/test-spawn-warmup.ts`), one `spawnSync(["true"])` on Linux before any test, so the loop's fd is a low number held from the start. Pinned by `scripts/test/spawn-warmup.test.ts`. The earlier retry (`scripts/test-spawn-retry.ts`, `docs/fix/ci-flaky-linux-spawn.md`) was removed: the fault never recovered on retry. Product code that calls `spawnSync` late in a long-lived process could in principle hit the same thing; not observed outside the test runner.

