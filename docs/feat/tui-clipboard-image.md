# feat/tui-clipboard-image — Paste a clipboard image into the TUI

> **Status:** review (Windows live use recorded in Review round 2)
> **Branch:** `feat/tui-clipboard-image`
> **Type:** feat · **Size:** M · **Blast:** cross-module · **Suited:** ergo + fresh-context review
> **Changelog:** `changelog.d/tui-clipboard-image.added.md`

## Context

*— ergo, 2026-12-23*

Copying an image (Win+Shift+S, Snipping Tool, Paint, a browser's «Copy image»)
puts image bytes on the clipboard and no text. Pasting it into the TUI does
nothing on any OS today; on Windows Terminal the failure is structural, because
WT handles Ctrl+V itself and sends the application an **empty bracketed paste**
(`ESC[200~ESC[201~`) when the clipboard holds only a bitmap.

Evidence, reproduced on the Windows test PC (Win 11 26300, WT, PowerShell 5.1,
released v0.15.2 and a build of main `0279ce296`):
`.tentacle/tmp/win-paste/REPORT.md` (2026-12-23, Layer A raw-stdin table and
Layer B TUI screenshots). The report also verified the adjacent working paths:
a file copied in Explorer pastes its path, and the `model.images`-off refusal
is shown.

Local repro on this branch (the capability is missing in the pure paste path,
independent of the OS clipboard):

```console
$ bun .tentacle/tmp/tui-clipboard-image/repro.ts
empty bracketed paste: {"text":"","buffer":null,"consumed":true}
pasteTarget(empty): null
```

The three silent drops are `packages/tui/src/keys/layer-dialog.ts:197` (empty
bracketed paste), `packages/tui/src/App.tsx:2572-2584` (the unterminated-paste
timeout) and `packages/tui/src/paste.ts:84` (`pasteTarget` returns `null` for
`""`). `packages/tui/src/clipboard.ts:59-65` reads text only on every OS.

**Core journey:** a user copies an image, pastes it (Ctrl+V in WT, Cmd+V or a
terminal paste elsewhere), and gets the existing inline `[name]` attachment
token — or a short notice when the clipboard has nothing usable. It is a
TUI-local capability; the only cross-process leg is the *existing* attachment
upload (`routeAttach` → the session's `attachImage`), which already has its own
TUI/daemon/pod coverage. No protocol, daemon, phone or permission-routing
change is made.

## Implementation

*— ergo, 2026-12-23*

### Load-bearing assumption

An image read can be handed to the **existing** `routeAttach(path)` and inherit
all attachment semantics (byte sniffing, the 15 MB cap, the `model.images`
refusal, the inline token, and the pod upload), because `routeAttach` takes a
local path and `decideAttachment`/`routeDecision` do the rest
(`packages/tui/src/useAttachments.ts:234-310`,
`packages/tui/src/attach-files.ts:456-487`). The image reader must therefore
resolve only **after** the temp file is complete, and the temp file must be a
real local file the existing `FileProbe` can read.

### Preconditions

- `pasteLayer` is a pure key layer and `routeAttach` is already an effect
  (`packages/tui/src/keys/layer-dialog.ts:181-205`,
  `packages/tui/src/keys/effects.ts:70-71`,
  `packages/tui/src/keys/execute.ts:234-235`). A new `pasteClipboardImage`
  effect is the same shape: the pure layer decides, the App performs I/O.
- `routeAttach` serializes decisions on `attachChainRef` and drops results after
  unmount via `attachGenRef` (`packages/tui/src/useAttachments.ts:236-275`), so
  an async image read feeding it cannot race a second paste or write into a
  dead view.
- `App` already has an injectable text clipboard seam (`paste`,
  `packages/tui/src/app-types.ts:918-919`, default `readClipboard` at
  `packages/tui/src/App.tsx:325`). The image reader gets the same shape.
- `withHiddenWindow` is the repo's one spawn-option helper and is safe on every
  OS (`packages/core/src/spawn.ts:9-14`, exported by `@tentacle/core`); the
  Windows image spawn must use it so no console window flashes over the TUI.
- The clipboard module's tests already inject every spawn
  (`packages/tui/test/clipboard.test.ts:40-78`); the image reader follows that
  seam and no test touches a real clipboard.
- Pod rule (AGENTS §7): reading the laptop's clipboard is a **laptop-local**
  action. The pod receives only the bytes the user chose to attach, through the
  existing `attachImage` path. No pod-originated request, blob, approval or
  credential is added.

### Design

1. **Pure decision** (`packages/tui/src/paste.ts`): add
   `pastePlan({clean, replyOpen, panelOpen})` returning
   `{kind:"text", target}` (today's `pasteTarget`), `{kind:"image"}` for an
   empty paste on the main input with no panel, or `{kind:"none"}`. The empty
   case is the new capability and is the only new branch; non-empty behaviour is
   unchanged. `pasteTarget` stays as the text rule.
2. **Pure layer** (`packages/tui/src/keys/layer-dialog.ts`): in `pasteLayer`,
   run the plan. Non-empty text still emits `routeAttach`; an empty paste on the
   main input emits the new `pasteClipboardImage` effect; behind a panel it
   emits nothing (the hidden input is never edited).
3. **Effect** (`packages/tui/src/keys/effects.ts`,
   `packages/tui/src/keys/execute.ts`): `pasteClipboardImage` calls the App
   host, which invokes the injected image reader and:
   - path → `routeAttachRef.current(quotePathForPaste(path))` (existing
     token/chip, limits, images-off refusal, pod copy). The quote is required
     because `%TEMP%` can be `C:\Users\John Doe\…` and `routeAttach`
     tokenizes its input like a shell;
   - `null` → one `info` notice, «Nothing to paste — the clipboard has no text
     or image»;
   - rejection → the existing «Couldn't paste / no clipboard here» notice.
4. **Timeout** (`App.tsx:2572-2584`): use the same `pastePlan`, including the
   empty case (`buf !== null`, not `if (buf)`), so a truncated empty paste takes
   the same image path instead of silence.
5. **Ctrl+V** (`App.tsx:3039`): when the text read resolves empty, run the
   image plan instead of returning silently. Non-empty text keeps today's
   `pasteTarget` behaviour. The reply-field Ctrl+V stays text-only: an image
   cannot be inserted into a permission reply, and attaching behind the dialog
   would edit the hidden input.
6. **I/O adapter** (`packages/tui/src/clipboard.ts`):
   `readClipboardImage(over?): Promise<string | null>` with injectable
   `run`, `readBytes`, `writeFile`, `imagePath` and `platform`/`env`:
   - Windows: one **constant** `powershell.exe -NoProfile -NonInteractive -STA
     -Command` script using `System.Windows.Forms.Clipboard::GetImage`, saving
     PNG to `$env:TENTACLE_CLIP_OUT`; exit 3 means no image. The output path is
     only ever an env var, never interpolated; spawned through
     `withHiddenWindow`.
   - macOS: fixed `osascript` args reading `the clipboard as «class PNGf»` and
     writing the file named by `TENTACLE_CLIP_OUT` (no path in the script).
   - Linux: `wl-paste -t image/png`, then
     `xclip -selection clipboard -t image/png -o`; non-empty stdout bytes are
     written to the temp PNG by the adapter.
   - Temp files live in one per-process `0700` directory under `os.tmpdir()`,
     removed on process exit (the `os-open.ts` pattern). No clipboard bytes are
     written into the config dir or a session log.
   - WSL uses its Linux clipboard tools like any Linux desktop; a Windows-first
     WSL image path would need `wslpath` and is deliberately out of scope.
7. **App seam** (`app-types.ts`, `App.tsx`): `pasteImage?: () =>
   Promise<string | null>` defaulting to `readClipboardImage`; the host method
   `pasteClipboardImage` is the one place that turns a path/null/rejection into
   `routeAttach`/notice.

### Files

In dependency order:

- `packages/tui/src/paste.ts` — `pastePlan`, `quotePathForPaste`,
  `NOTHING_TO_PASTE` (pure).
- `packages/tui/src/clipboard.ts` — `readClipboardImage`, constants, temp dir,
  `withHiddenWindow` Windows spawn.
- `packages/tui/src/keys/effects.ts` — the `pasteClipboardImage` effect.
- `packages/tui/src/keys/execute.ts` — `KeyHost.pasteClipboardImage` +
  dispatch.
- `packages/tui/src/keys/layer-dialog.ts` — empty-paste decision.
- `packages/tui/src/app-types.ts` — `pasteImage` prop.
- `packages/tui/src/App.tsx` — import/default, timeout, Ctrl+V, host method.
- Tests: `packages/tui/test/paste.test.ts`,
  `packages/tui/test/keys-layers.test.ts`,
  `packages/tui/test/clipboard.test.ts`,
  `packages/tui/test/app-clipboard-image.test.tsx` (new).
- `changelog.d/tui-clipboard-image.added.md`, this doc.

### Failure modes

- **No image / empty clipboard:** reader resolves `null`; exactly one notice,
  no token, no silence. On Linux an empty successful read falls through to the
  next tool and then to `null`.
- **Tool missing or non-zero:** that candidate is abandoned; Linux tries the
  next; Windows/macOS resolve `null`. A spawn that throws resolves `null` too
  (the caller's notice, never an unhandled rejection).
- **Panel open / permission reply open:** no image read and no hidden-input
  edit; a reply Ctrl+V remains text-only.
- **Non-empty text paste or Ctrl+V:** unchanged path; no image read.
- **Images off / over cap / not an image:** `routeAttach`'s existing refusal
  notices; the image reader does not bypass or duplicate them.
- **Unmount while reading:** the reader's result reaches `routeAttach`, whose
  `attachGenRef` check drops the decision after unmount; no state write.
- **Concurrent pastes:** serialized by `attachChainRef`; the existing duplicate
  refusal applies to the same bytes.
- **Temp file lifetime:** per-process dir removed on exit; even if the process
  is killed, the file is under the OS temp dir and the draft holds the bytes in
  memory once attached.
- **Windows path/quoting:** the path is an env var, the script is constant, and
  `-STA` is explicit (WinForms clipboard requires it); `windowsHide` prevents a
  console flash.

### Tests

Red first, then implementation; each test pins the property it names.

- `paste.test.ts` — `pastePlan`: empty + main input → `{kind:"image"}`; empty +
  reply/panel → `{kind:"none"}`; non-empty → the same `reply`/`attach` targets
  as `pasteTarget`.
- `keys-layers.test.ts` — `ESC[200~ESC[201~` on the main input emits
  `pasteClipboardImage` and stops at `paste`; behind a panel it emits nothing;
  a text paste still emits `routeAttach`.
- `clipboard.test.ts` — injected `run`/`readBytes`/`writeFile`/`imagePath`:
  - win32: exact `powershell.exe … -STA -Command <constant>` argv, env
    `TENTACLE_CLIP_OUT` = the injected path, the script does not contain that
    path, exit 0 → path, exit 3 → `null`;
  - darwin: exact `osascript` argv containing `«class PNGf»`, same env, exit
    0 → path, non-zero → `null`;
  - linux: `wl-paste -t image/png` bytes → `writeFile(path, bytes)` → path;
    empty/failed wl-paste falls through to
    `xclip -selection clipboard -t image/png -o`; all empty → `null`, no write;
  - default adapter: `Bun.spawn` receives `windowsHide: true` for the Windows
    command (the repo's `recordBunSpawn` seam), so the hidden-window property is
    pinned, not assumed.
- `app-clipboard-image.test.tsx` (TUI through `ink-testing-library`, fake
  `SessionController` + `FileProbe`):
  - empty bracketed paste + `pasteImage` → the reader is called once and
    `[clip.png]` appears in the input;
  - empty bracketed paste + `pasteImage` → `null` → the «Nothing to paste»
    notice appears, input unchanged;
  - Ctrl+V with `paste` resolving `""` → the same image read/token;
  - a non-empty text paste never calls the image reader.
- Non-vacuity: after green, revert the empty-paste branch once, confirm the
  TUI test fails on its `[clip.png]` assertion, restore, and record the output.

## Execution

*— ergo, 2026-12-23*

As-built, in order:

1. **Red tests first.** Added the clipboard/paste/layer/App tests, with a
   `readClipboardImage` stub returning `null` and a `pastePlan` stub that kept
   the old empty→nothing behaviour (so the red was on the property, not on an
   import). `bun test packages/tui/test/paste.test.ts
   packages/tui/test/keys-layers.test.ts packages/tui/test/clipboard.test.ts
   packages/tui/test/app-clipboard-image.test.tsx` → **69 pass, 13 fail**, all
   13 on the intended assertions (commands not run, reader not called, token
   missing, notice missing).
2. **Implementation.** `paste.ts` (`pastePlan`, `quotePathForPaste`,
   `NOTHING_TO_PASTE`), `clipboard.ts` (`readClipboardImage`, fixed per-OS
   commands, `withHiddenWindow`, per-process temp dir), the
   `pasteClipboardImage` effect + host method, the empty-paste branch in
   `pasteLayer`, the timeout (`buf !== null`), and the empty Ctrl+V text-read
   branch in `App.tsx`, with `pasteImage` injected through `AppProps`.
3. **Green.** The same targeted run → **82 pass, 0 fail**; after the review's
   spaced-path fix and a round-trip assertion → **83 pass, 0 fail** (targeted
   set), and `bun test packages/tui/test` → **3961 pass, 0 fail**.
4. **Non-vacuity by mutation.** Temporarily made `pastePlan` return
   `{kind:"none"}` for the empty case: the App test failed with
   `reads: expected 1, received 0` and the missing notice (3 fail); restored
   the file, targeted run green again (`rg MUTATION` → none).
5. **Fresh-context review** (`docs/REVIEWER-BRIEF.md` scope) returned
   changes-requested: (a) a `%TEMP%` path containing a space was re-tokenized
   by `routeAttach` as prose, so the image read succeeded but nothing attached;
   (b) this Execution section was still empty. Fixed (a) with
   `quotePathForPaste` (quote + escape `\(`/`"`, exactly `tokenizePaths`'s
   double-quote rules), a pure round-trip test, and a spaced-path App test;
   the follow-up re-review **closed the major finding** and approved the code
   with nits.
6. **Final gate** (`bun run check`): typecheck clean, `biome check .` clean
   (3942 files), tests **30199 pass, 28 skip, 0 fail**, 359628 `expect()`
   calls, 2099 files. One intermediate parallel run had 3 unrelated
   timing/flake failures (`clear-resume`, `diagram-lines`,
   `harness-permissions`); all passed serially and the final full run was
   green.

**Drift from Implementation:** none in shape. Two details were added after
review: the temp path is quoted before `routeAttach` (above), and the App keeps
calling `pasteTarget` for a non-empty Ctrl+V (the empty branch uses
`pastePlan`) so the S13 structural pin still sees the pure helper in use. WSL
remains out of scope, as planned.

**Live use.** macOS (this host, 2026-12-23): set the clipboard to a 1×1 PNG,
called the real `readClipboardImage({platform:"darwin"})`, got
`/var/folders/…/T/tentacle-clipboard-ScIoQ3/clip-1.png` with the 8-byte PNG
signature, then restored the prior text clipboard. The Windows test PC was
**not reachable** (`PC_SSH` unset, the host is macOS), so the Windows
PowerShell path and Linux tools are verified only through the injected-spawn
tests. Per AGENTS §10 the task stays in `execution` until a Windows paste is
recorded.

## Review

### Round 2 — fresh context, re-run + live Windows

*— claude-opus-5-5 (fresh-context reviewer, different model family from the executor), 2026-12-23*

**Verdict: APPROVE** (with nits; none blocks the merge).

**Gate (re-run, this branch `69ec06340`):** `bun run check` exit 0 — typecheck
clean, `biome check .` 3942 files clean, **30199 pass, 28 skip, 0 fail**
(30227 tests, 2099 files, 192 s). Targeted set: 83 pass, 0 fail. Tree clean,
commit has no trailers, no leftover `bun test` process.

**Live use (Windows test PC, Win 11 26300, Windows Terminal, desktop session via
a scheduled task, `TARGET=bun-windows-x64 bun run compile` of this branch,
isolated `TENTACLE_CONFIG_DIR`, clipboard set with `Clipboard.SetImage`, keys
with SendInput):**

| step | result |
|---|---|
| image on clipboard, Ctrl+V (WT sends the empty bracketed paste) | `❯ [clip-1.png]`; `%TEMP%\tentacle-clipboard-XXXX\clip-1.png` 317 B |
| same image again | existing duplicate refusal («this image is already attached») |
| empty clipboard, Ctrl+V | notice «Nothing to paste — the clipboard has no text or image» |
| path text / prose Ctrl+V | `[shot.png]` / `ciao mondo` inserted — text paste unchanged |
| `model.images false`, image Ctrl+V | existing «Images are off» refusal, no token |
| child spawn during each read | `powershell` child `MainWindowHandle=0` (no visible console, `withHiddenWindow`) |
| clean `/quit` | that process's temp dir removed |

The PC was cleaned (work dir, scheduled task, processes, clipboard, and the temp
dir of the one TUI the driver had to kill). Not run live: the conhost
pass-through Ctrl+V (my driver's conhost window never took focus — run invalid,
the path is pinned only by the App test), Linux, and **macOS: the M1 test Mac
was not reachable** (its SSH key is not present on this machine).

**Mutation (each reverted; tree byte-identical after):** no image effect in
`pasteLayer` → 3 fail; App empty-Ctrl+V branch off → 1 fail; no
`withHiddenWindow` → 1 fail; no path quoting → 2 fail; path interpolated into the PowerShell script, or
its `if($i)` guard changed → 2 fail each. **Survived:** (M5) the
exit-time temp-dir removal disabled → 0 fail; (M8) the timeout path back to
`if (buf)` → 0 fail.

**Premises:** `layer-dialog.ts` empty-paste drop, `paste.ts` `pasteTarget("")`
→ null, `clipboard.ts` text-only read — TRUE (as in the diff's base). Reuse of
`routeAttach` — TRUE, confirmed live (duplicate and images-off refusals are the
existing ones). Permission layer consumes keys before `pasteLayer`
(`keys/layers.ts:48-56`) — TRUE, so no image is attached behind an ask.

**Findings (nits):**
1. `packages/tui/src/App.tsx` paste-timeout branch (`buf !== null`): no test
   pins the empty case (M8 survives).
2. `packages/tui/src/clipboard.ts` `defaultImagePath` exit cleanup: no test (M5
   survives); verified live only.
3. A refusal notice for a pasted image shows the full temp path
   (`C:\Users\…\Temp\tentacle-clipboard-…\clip-2.png: this image is already
   attached`) — cosmetic.
4. The Context's «Cmd+V … elsewhere» is unverified on macOS: Terminal/iTerm2 may
   send nothing for an image-only clipboard (then only Ctrl+V → empty `pbpaste`
   works). Verify on a Mac before claiming it.
5. Executor behaviour: the macOS «live use» in Execution was run on the owner's
   own Mac, setting its clipboard — the owner's rule is never to touch this
   Mac's clipboard or screen; use the test Mac.

**Attacks tried:** shell injection (script constant, path only via env — M6/M7
fail, holds); console flash (live `hwnd=0`, holds); behind a panel / permission
ask (no read, holds); double paste of same image (existing refusal, holds);
quit with draft (temp dir removed, holds); killed process (dir stays under
`%TEMP%`, as the plan says).

**Executor:** plan source-verified and followed, red-first recorded, honest
about not reaching Windows; one rule slip (finding 5).

### Round 1

*— ergo (fresh-context reviewer: glm), 2026-12-23*

Adversarial pass after the gate was green, then a focused re-review of the
fix. Verdict: **approve-with-nits** (initial changes-requested, major closed).

- **Closed (major):** the spaced `%TEMP%` path (finding 1). The re-review
  verified the quote/escape round-trip against `tokenizePaths`, the App test's
  spaced path really fails without quoting, always-quoting is safe for normal
  paths, and a vanished temp file still falls back to text (no loss, no
  silence).
- **Accepted residual risks / nits:** (a) a missing or broken clipboard tool
  resolves `null` and therefore shows the same «Nothing to paste» notice as an
  empty clipboard (the Windows exit-3 contract stays distinct in the reader;
  the App deliberately has one quiet message); (b) the permission-reply field
  remains text-only and an empty paste there is silent by design — an image
  cannot be typed into a reply, and attaching behind the dialog would edit the
  hidden input; (c) the App tests use the repository's fixed `delay(...)`
  pattern rather than a polling helper; (d) no live Windows/Linux run, as
  stated in Execution.
- **What holds:** pure decision + effect wiring, `-STA`/constant-script/env-only
  path, `windowsHide`, per-OS command/env tests, Linux fall-through and empty
  guards, temp-dir cleanup, `attachChainRef`/`attachGenRef` race protection,
  panel/reply precedence, non-empty paste unchanged, no protocol/daemon/pod
  capability added, no direct terminal writes, and the S13/key-route structural
  tests.
- **Test quality:** red was on the intended assertions; non-vacuity was shown
  by mutation; the App test drives real Ink stdin → layers → host → injected
  reader, and the spaced-path case fails if the quoting is removed.