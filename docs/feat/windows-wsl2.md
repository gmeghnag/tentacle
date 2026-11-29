# feat/windows-wsl2 — WSL2 officially supported

> **Status:** implementation (APPROVED)
> **Branch:** `feat/windows-wsl2`
> **Type:** feat · **Size:** S · **Blast:** contained · **Suited:** any model + standard Review
> **Changelog:** `changelog.d/windows-wsl2.added.md`

## Context

*— claude-sonnet-5-5, 2026-11-29*

W0 of `docs/eval/windows-support.md` (:351), spec in its "What WSL2 needs"
section (:242-276); owner, 2026-11-29: «parti con W0 e W1». WSL2 is a Linux
kernel, so the eval expects the Linux paths and binary to work (reasoned, not
tested). The gaps are in host integration:

- **Opener:** every non-darwin platform gets `xdg-open`
  (`packages/tui/src/os-open.ts:70`, used at :101-104 for links and :140-141
  for artifacts). WSL usually has none.
- **Clipboard:** non-darwin, non-win32 tries only `wl-copy`/`xclip`/`xsel` and
  `wl-paste`/`xclip`/`xsel` (`packages/tui/src/clipboard.ts:6-28`).
- **Docs:** install says "macOS or Linux" (`INSTALL.md:3`, `README.md:40`).
  The installer already takes the Linux path under WSL
  (`scripts/install.sh:133-139`).

Constraint: no WSL machine here. The code is unit-tested behind injected
env/fs/spawn; the owner runs the checklist (Execution/Review) on a Windows PC.

**Repro** (2026-11-29, `.tentacle/tmp/windows-wsl2/repro.ts`, run with `bun`):

```ts
const root = "/Users/gmeghnag/tentacle/.tentacle/worktrees/windows-wsl2/packages/tui/src";
const { createLinkOpener } = await import(`${root}/os-open.ts`);
const { copyToClipboard, readClipboard } = await import(`${root}/clipboard.ts`);
const { normalizeUrl } = await import(`${root}/links.ts`);

// Fake a WSL host: linux + WSL_DISTRO_NAME; every spawn is recorded, none runs.
Object.defineProperty(process, "platform", { value: "linux" });
process.env.WSL_DISTRO_NAME = "Ubuntu";
const seen: string[] = [];
(Bun as unknown as { spawn: unknown }).spawn = (argv: string[]) => {
  seen.push(argv[0] ?? "");
  throw Object.assign(new Error("not found"), { code: "ENOENT" });
};
const say = (e: unknown) => console.log("  ->", (e as Error).message.slice(0, 60));
console.log("link");
await createLinkOpener({ env: {} }).open("https://e.com/").catch(say);
console.log("copy");
await copyToClipboard("x").catch(say);
console.log("paste");
await readClipboard().catch(say);
console.log("spawned:", seen.join(" "));
console.log("href:", normalizeUrl(new URL("https://e.com/a,b?x=1&y=$(z);'|^%25#,c").href));
```

```
link
  -> no xdg-open
copy
  -> no clipboard tool available (wl-copy: Error: not found; xcli
paste
  -> no clipboard tool available (wl-paste: Error: not found; xcl
spawned: xdg-open wl-copy xclip xsel wl-paste xclip xsel
href: https://e.com/a,b?x=1&y=$(z);%27|^%25#,c
```

The last line matters for the design: a URL that passes `normalizeUrl` can
still hold `& | ^ % $ ( ) ; ,`.

## Implementation — APPROVED

*— claude-sonnet-5-5, 2026-11-29 (details delegated by the owner)*

### Load-bearing assumption

The openers and the clipboard each go through ONE module, so a WSL branch in
those two covers every TUI path.

- Links and artifacts: `createLinkOpener` / `createArtifactOpener` are built at
  `packages/tui/src/run.tsx:220-221`; both choose the command through
  `osOpener` (`os-open.ts:101`, `:140`).
- Clipboard: the App defaults are `copyToClipboard` / `readClipboard`
  (`App.tsx:245-246`); selection copy (`useMouse.ts:149`), `/copy`
  (`commands/copy.ts:16`), `/previews` (`usePanels.ts:481`) and both Ctrl+V
  paths (`App.tsx:2249`, `:2392`) use those two.

### Preconditions

- The opener is one argv spawn, never a shell, with quiet stdio
  (`os-open.ts:22-24`, `:86-89`). This stays true.
- `normalizeUrl` refuses spaces and control bytes and bounds the length
  (`links.ts:40`, `:100-102`) but keeps shell metacharacters and commas (Repro).
- An SSH session never opens a link (`links.ts:363`). Unchanged.
- Artifact file names are `<sha8>.<ext>` from our own map: png, jpg, gif, webp,
  heic, html, pdf, md, txt, json (`artifact-open.ts:55-74`, `:118`). Pod bytes
  always confirm (`:116`). Neither changes.
- Pasted text is CRLF→LF normalised on both Ctrl+V paths (`paste.ts:44`;
  `App.tsx:170`, `:2251`, `:2394`), so Windows line ends need no new code.

### Unverified external behaviour

These come from the model's knowledge of Windows/WSL; web search was not
permitted in this session and there is no WSL host. Each has a checklist item.

| # | Assumed | If wrong |
|---|---|---|
| U1 | `explorer.exe <http-url>` opens the default browser, with `&`, `?`, `#`, `%XX` intact | follow-up: `rundll32.exe url.dll,FileProtocolHandler <url>` (argv, no shell) |
| U2 | `explorer.exe` exits 1 even on success | tighten to 0 only |
| U3 | `explorer.exe` can treat `,` in its argument as a separator | the encoding is then merely unnecessary |
| U4 | `clip.exe` reads BOM-less UTF-16LE as Unicode | follow-up: `powershell.exe … Set-Clipboard` reading UTF-8 stdin |
| U5 | The PowerShell read command returns the clipboard as UTF-8, no added newline | fix the constant command |

### Orchestrator decisions

- **D1 Detection.** WSL ⇔ platform `linux` AND (`WSL_DISTRO_NAME` non-empty OR
  `/proc/version` matches `/microsoft/i`; a read error ⇒ false). A container on
  a WSL2 kernel may match: harmless, because both features fall back to the
  Linux tools.
- **D2 Location.** `packages/tui/src/host-env.ts`, not the eval's
  `core/src/platform/` (:326-330): the TUI is the only consumer. W2 moves it if
  a second package needs it.
- **D3 Opener = `explorer.exe`, argv only.** Not `cmd.exe /c start`: cmd
  re-parses `& | ^ %`, so a model-supplied URL could run a command on Windows,
  breaking "never a shell". Not `wslview` or `powershell Start-Process`: they
  put the URL through a script/command line whose quoting cannot be verified
  here. Files are converted with `wslpath -w <path>` first.
- **D4 Commas.** The URL handed to `explorer.exe` has every `,` replaced by
  `%2C` (U3: never give it a splittable argument). The `xdg-open` fallback and
  every notice keep the original URL. A converted file path holding `,` is
  refused.
- **D5 Exit codes.** For `explorer.exe` only, 0 and 1 are success (U2). Cost: a
  real failure that exits 1 shows no notice; accepted, checklist item.
- **D6 Copy** = `clip.exe` with the text on stdin as UTF-16LE, no BOM (U4;
  UTF-8 is expected to mangle accents; a BOM risks an invisible first
  character in the clipboard).
- **D7 Paste** = `powershell.exe -NoProfile -NonInteractive -Command <constant>`
  with the constant
  `[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; [Console]::Out.Write((Get-Clipboard -Raw))`.
  No data is ever interpolated into it.
- **D8 Order.** On WSL the Windows tool first, then the existing Linux list
  (interop off, `appendWindowsPath=false`, WSLg). No hard-coded
  `/mnt/c/Windows/...` paths.
- **D9 Support statement.** "Windows through WSL2" (x64/arm64, glibc distro).
  Documented as not supported: native Windows; the browser tools with Windows
  Chrome; keep-awake (`keep-awake.ts:47` already logs; Windows may sleep).
  Recommended: projects in the Linux filesystem, not `/mnt/c`.
- **D10 Merge does not wait for the checklist** (no machine yet). Review lists
  U1–U5 and the checklist as unverified; the owner runs it on the Windows PC and
  records results here.

No §7 trust rule is weakened (single argv spawn, quiet stdio, pod confirm
unchanged), so there are no owner questions.

### Design

`host-env.ts` (new, pure with injected effects):

```ts
export interface HostEnv {
  readonly platform: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly readFile: (path: string) => string; // default: readFileSync utf8
}
export function isWsl(over?: Partial<HostEnv>): boolean; // D1
```

`os-open.ts`:

- `OsOpenDeps` gains `wsl: () => boolean` (default `isWsl()`) and
  `winPath: (path: string) => Promise<string>` (default: `wslpath -w <path>`,
  stdout piped, stderr and stdin ignored; trims the trailing newline; rejects on
  a non-zero exit or empty output; a missing binary keeps `code: "ENOENT"`).
- One private `launch(deps, target)` used by link and artifact, where target is
  a URL or a file path. Not WSL: exactly today's behaviour, errors included
  (`LinkOpener` keeps its ENOENT renaming). WSL:
  1. argument = URL with `,`→`%2C` (D4), or `winPath(path)`;
  2. spawn `[explorer.exe, argument]` with `QUIET_STDIO`; accept 0/1; any other
     code rejects `explorer.exe exited with code N`;
  3. only when the Windows tool cannot be used (an `ENOENT`/`ENOEXEC` throw from
     `explorer.exe`, or an `ENOENT` from `wslpath`) spawn
     `[xdg-open, original URL or Linux path]`, which must exit 0;
  4. both missing ⇒ reject with `code: "ENOENT"`,
     `path: "explorer.exe or xdg-open"`, so `linkOpenError` (`links.ts:373`)
     names both.
- Update the module comment.

`clipboard.ts`:

- `ClipboardDeps = HostEnv & { write(argv, bytes: Uint8Array): Promise<number>;
  read(argv): Promise<{ code: number; out: string }> }`. Defaults are today's
  two `Bun.spawn` shapes (:34-37, :54-56), stderr ignored.
- `copyToClipboard(text, over?)` / `readClipboard(over?)`: the optional second
  argument keeps the `App.tsx` / `app-types.ts` signatures valid.
- Candidates are computed from the injected platform + `isWsl`. A write
  candidate carries its encoding: `clip.exe` UTF-16LE
  (`Buffer.from(text, "utf16le")`), all others UTF-8 as today.
- darwin, native win32 and plain Linux: same argv, order, bytes and errors.

Docs: `INSTALL.md` first line becomes "On macOS or Linux (x64 and arm64), or
Windows through WSL2", plus a short **Windows (WSL2)** section: `wsl --install`;
run the `curl` line inside the distro; keep projects under `~`; Docker Desktop's
WSL integration or podman inside the distro; links and clipboard need Windows
interop with the Windows PATH appended; the D9 limits. `README.md:40` gets the
same first line. Changelog (`added`): **Windows through WSL2 is supported**,
links, artifacts and the clipboard reach Windows.

### Files

1. `packages/tui/src/host-env.ts` (new)
2. `packages/tui/src/os-open.ts`
3. `packages/tui/src/clipboard.ts`
4. `packages/tui/test/host-env.test.ts` (new), `test/os-open.test.ts`,
   `test/clipboard.test.ts` (new)
5. `INSTALL.md`, `README.md`
6. `changelog.d/windows-wsl2.added.md`

No protocol, daemon, client, cli or persistence change.

### Failure modes

| Case | Outcome |
|---|---|
| `/proc/version` unreadable, no env var | not WSL ⇒ today's behaviour |
| `WSL_DISTRO_NAME` missing (sudo, service, ssh) | `/proc/version` decides |
| False positive (container on a WSL2 kernel) | Windows tool ENOENT ⇒ Linux fallback |
| Interop off / Windows PATH not appended | `ENOENT` (tool absent) or `ENOEXEC` (on `PATH` but unrunnable: the `WSLInterop` binfmt entry is gone) ⇒ Linux tools; if none, the existing notice names what was tried |
| `explorer.exe` throws anything else (`EACCES`, …) | rejects ⇒ notice; no fallback |
| `wslpath` exits non-zero or prints nothing | rejects; nothing spawned |
| `clip.exe` / PowerShell non-zero or throws | next candidate; all fail ⇒ existing rejection ⇒ `_Clipboard unavailable._` / copy notice |
| Empty or image-only clipboard | `""`; the paste handlers ignore it |
| CRLF from Windows | `sanitizePasted` |
| Non-http URL | refused before any spawn, as today |
| tentacle runs as a Linux user Windows cannot read (e.g. root vs default user), temp dir `0700` | Windows may refuse the file; checklist item, mode unchanged |
| PowerShell cold start (about a second, unverified) | paste is already async; nothing blocks the UI |

### Tests

All with injected deps; no test may depend on the host being, or not being, WSL
(the existing `fake()` at `os-open.test.ts:26-54` gets `wsl: () => false` and a
`winPath` that throws). For red-before-green, first add the new seams as stubs
(`isWsl` returns false, deps accepted but unused) so the failure is on the
assertion, not on an import.

`host-env.test.ts`: darwin + env var ⇒ false, file not read; linux + env var ⇒
true; empty env + WSL2 version string ⇒ true; WSL1 `Microsoft` ⇒ true; plain
linux ⇒ false; empty-string env var + plain linux ⇒ false; `readFile` throws ⇒
false.

`os-open.test.ts`, WSL block:

- link: exactly one spawn `["explorer.exe", url]`, quiet stdio, `&` untouched;
- commas arrive as `%2C`; argv[0] is never cmd/powershell/wslview;
- exit 1 resolves, exit 2 rejects;
- `explorer.exe` ENOENT ⇒ `xdg-open` with the ORIGINAL URL; its exit 1 rejects;
- `explorer.exe` ENOEXEC (interop off, tool still on `PATH`) ⇒ the same fallback,
  for a link and for an artifact (the Linux path, not the converted one); a
  broken `xdg-open` keeps its own errno;
- both ENOENT ⇒ rejects with `path: "explorer.exe or xdg-open"`;
- a non-ENOENT/non-ENOEXEC throw rejects with one spawn only;
- non-http URL ⇒ no spawn;
- artifact: bytes written as today, `winPath` gets the Linux path, spawn gets
  the converted one; `winPath` ENOENT ⇒ `xdg-open` with the Linux path; other
  `winPath` failure or a comma in the result ⇒ rejects, no spawn.
- production seams (`osOpenDeps`, exported): the default `wsl` IS `isWsl` (a WSL
  host ⇒ true, a plain Linux one ⇒ false), the default `winPath` really runs
  `wslpath` (it converts, never echoes; `ENOENT` when absent), and `wslPath`'s
  own rows with an injected runner: one trailing newline trimmed (LF and CRLF),
  a non-zero exit rejects even with output, empty output rejects, a missing
  binary keeps `code: "ENOENT"`.

`clipboard.test.ts`:

- WSL copy of `"è €\n漢 😀"`: first argv `["clip.exe"]`, bytes equal the
  UTF-16LE encoding, first two bytes are not `FF FE`;
- `clip.exe` throwing, and exiting non-zero ⇒ `wl-copy` receives UTF-8;
- WSL paste: the exact argv of D7, output returned unchanged; failure ⇒
  `wl-paste`; empty ⇒ `""`; all fail ⇒ rejects naming each;
- darwin, win32, plain linux: argv order and UTF-8 bytes pinned (these pass
  before and after: they guard the refactor);
- default `write`/`read` adapters round-trip through `sh -c 'cat > <tmp file>'`
  and `cat <tmp file>` (never the real clipboard).

Mutation check: make `isWsl` ignore `/proc/version`; send UTF-8 to `clip.exe`;
drop the comma replacement. Each must turn a test red.

### Validation

`bun test packages/tui/test/{host-env,os-open,clipboard}.test.ts` while
iterating; `bun run check` before Review.

## Execution

*— claude (Anthropic), 2026-11-29. The exact model id is not exposed in this
session; the running agent is a Claude-family executor. Files touched:
`host-env.ts` (new), `os-open.ts`, `clipboard.ts`, three test files, `INSTALL.md`,
`README.md`, `changelog.d/windows-wsl2.added.md`.*

### Load-bearing check, re-run first (passed)

`createLinkOpener` / `createArtifactOpener` are built only at `run.tsx:220-221`,
and both reach the OS through `osOpener` (`os-open.ts:101`, `:140` → now the one
`launch`). `copyToClipboard` / `readClipboard` are the App's defaults
(`App.tsx:245-246`); every other path uses the injected props (`useMouse.ts:149`,
`commands/copy.ts:16`, `usePanels.ts:481`, `App.tsx:2249`, `:2392`). A repo-wide
`rg` finds no other consumer of `OsOpenDeps`, `osOpener` or the clipboard
candidates. So one WSL branch per module does cover every TUI path.

Repro (`.tentacle/tmp/windows-wsl2/repro.ts`, inside the worktree because the
tooling cannot write outside it; gitignored either way) reproduced the doc's
output verbatim — `spawned: xdg-open wl-copy xclip xsel wl-paste xclip xsel`,
both notices, and the `normalizeUrl` line with `& | ^ % $ ( ) ; ,` intact.

### As built, in order

1. `host-env.ts` (new): `HostEnv` + `isWsl` (D1) — Linux **and** (non-empty
   `WSL_DISTRO_NAME` **or** `/proc/version` matching `/microsoft/i`; a read error
   ⇒ false; a non-Linux platform never reads the file). Stub-first: `isWsl`
   returned `false` → 4 red on the positive assertions → implemented → green.
2. `os-open.ts`: `OsOpenDeps` gains `wsl` (default `() => isWsl()`) and `winPath`
   (default `wslPath`, one `Bun.spawn` of `wslpath -w` with stdout piped and its
   own stream set, trailing newline trimmed, non-zero exit or empty output
   rejected, a missing binary unwrapped so `code: "ENOENT"` survives). One
   private `launch(deps, target)` now serves both openers: non-WSL = the old
   single spawn with its old errors; WSL = commas → `%2C` for a URL / `winPath`
   for a file, one `["explorer.exe", argument]` spawn accepting 0 and 1 (D5),
   then the Linux tool with the ORIGINAL target only on `ENOENT`, and both
   missing ⇒ `code: "ENOENT"`, `path: "explorer.exe or xdg-open"`. Seam-first
   (behaviour unchanged) kept all 16 old tests green, then the new WSL block was
   8 red on assertions → implemented → 28 green.
3. `clipboard.ts`: `ClipboardDeps = HostEnv & { write, read }`, candidates
   computed from the injected platform + `isWsl(deps)`, a write candidate
   carrying its encoding (`clip.exe` UTF-16LE, all others UTF-8), paste =
   `powershell.exe -NoProfile -NonInteractive -Command <D7 constant>` then the
   Linux list. darwin / win32 / plain Linux keep argv, order, bytes and errors.
   The seam export first (to avoid a red-on-import), 14 red on assertions, then
   14 green.
4. Docs (`INSTALL.md`, `README.md`) and the `added` changelog fragment.

### Drift from the Implementation (all additive, none changes a decision)

- `host-env.ts` also exports `hostEnv()` (the process's defaults), so
  `clipboard.ts` reuses one `readFileSync` default instead of duplicating it.
- `clipboard.ts` also exports `spawnClipboard` (the two default `Bun.spawn`
  adapters). Without an export the plan's "default adapters round-trip through
  `sh -c 'cat > …'`" test cannot exist; the test proves byte fidelity on the
  write side and UTF-8 capture on the read side, never touching a clipboard.
- The link opener's pre-existing `ENOENT` renaming now only fills in `path` when
  `launch` left it unset — otherwise it would clobber the both-missing
  `explorer.exe or xdg-open` that D3's step 4 asks `linkOpenError` to name.
- The comma guard is one check after the argument is computed: URLs are
  comma-replaced first (so it can never fire for them), a converted Windows path
  holding `,` is refused with no spawn.
- `os-open.test.ts`'s `fake()` took a third, optional `failure` argument
  (`missing`/`codes`/`throws`, per command) so interop-off and non-ENOENT cases
  are expressible without a second fake; existing calls are unchanged.

### Mutation checks (each turned its test red, then reverted)

| Mutation | Result |
|---|---|
| `isWsl` ignores `/proc/version` (`return false` in place of the test) | `host-env.test.ts`: 3 fail (kernel-decided cases) |
| UTF-8 sent to `clip.exe` (`Buffer.from(text, "utf8")`) | `clipboard.test.ts`: 1 fail (UTF-16LE bytes / length) |
| comma replacement dropped (`target.url`) | `os-open.test.ts`: 2 fail (comma arrives as `%2C`) |

### Narrow tests run

`bun test packages/tui/test/{host-env,os-open,clipboard}.test.ts` → 50 pass, 0
fail; `packages/tui/test/app-links.test.tsx` (the link-notice path) → 7 pass.
`bunx biome check` on the six changed files → clean. The full `bun run check` is
run by the orchestrator's gate after this branch, not here.

Unverified: U1–U5 and every manual checklist item below (no WSL host); the WSL
branch is exercised only through injected deps.

### Manual WSL2 checklist (owner, real Windows 11 + WSL2 Ubuntu)

Not run yet. Record result and date per line.

- [ ] Install with `install.sh` inside the distro; later `tentacle update`.
- [ ] Local TUI in Windows Terminal: mouse wheel, selection, paste, Shift+Enter, resize.
- [ ] Shell tool, a background job, Ctrl+C, quit: no orphan (`ps -ef`).
- [ ] `/sessions` and `--resume`.
- [ ] `serve` in WSL, `connect` from the Mac and the phone (NAT vs mirrored networking).
- [ ] `run --image` with Docker Desktop WSL integration, and with podman.
- [ ] `run --rm`, close the Terminal tab: workload removed.
- [ ] `run --detach`, then `attach`.
- [ ] k8s `run` with a kubeconfig in `~/.kube`.
- [ ] Click `https://example.com/a,b?x=1&y=2%20z#f`: default browser, query and fragment intact, comma as `%2C`, no Explorer folder window (U1, U3).
- [ ] A very long link (near 2048 characters) opens in the browser (U1).
- [ ] A successful open shows no error notice; note what a failing one shows (U2, D5).
- [ ] Open an HTML, a PNG and a PDF artifact: they open from `\\wsl.localhost\…`, note any Windows warning; the HTML page's `fetch` stays blocked; quitting removes the temp dir.
- [ ] `/copy` and mouse selection of `ascii`, `è à €`, `漢字`, `😀` and several lines; paste into Notepad: exact text, no stray first character (U4). Also copy a text that is only `漢字`.
- [ ] Ctrl+V in tentacle after copying the same strings in Windows: exact text, no extra trailing newline (U5); image-only clipboard does nothing.
- [ ] With `appendWindowsPath=false` (or interop off) in `/etc/wsl.conf`: a clear notice, no hang.
- [ ] A project under `/mnt/c`: note slowness or permission oddities.

### Fix round 1 — review findings 1–3

**1. MEDIUM — `xdg-open` fallback on `ENOEXEC`: FIXED.** `os-open.ts`: one
`cannotRun(error)` helper (`code === "ENOENT" || code === "ENOEXEC"`) replaces
the `!== "ENOENT"` test in `launch`'s **first** catch only — so interop off with
`explorer.exe` still on `PATH` now falls back to `xdg-open`, while a broken
`xdg-open` keeps its own errno, exactly as it does off WSL (deliberately not
widened: the second catch is unchanged). Red first: the three new tests failed
with the raw `error: Exec format error / code: "ENOEXEC"` escaping `open()`
(28 pass / 3 fail), green after. `INSTALL.md:31-34` now names both shapes of
interop off; the failure-mode table's "interop off ⇒ ENOENT" row and design
step 3 are corrected.

**2. MEDIUM — false keep-awake claim: FIXED (text).** `INSTALL.md:43-45` drops
"the TUI says so": `keep-awake.ts:37` `keepsAwake` is darwin-only, its warning
(`:47`) is behind `if (usable)`, and `relay.ts:187` passes the real platform, so
on Linux there is no message at all. The doc now says keep-awake is macOS-only
and Windows may sleep with nothing warning you. No code change (adding a WSL
notice is a behaviour change nobody approved).

**3. MEDIUM — untested production wiring: FIXED.** Pure additive seams:
`defaults()` → exported `osOpenDeps()`; the `wsl` dep is now typed
`(over?: Partial<HostEnv>) => boolean` and its default **is** `isWsl` (identity,
so a host override reaches it); `wslPath` is exported with an injectable
`PathRunner` (its real spawn is `runWslPath`, behaviour unchanged). Six tests in
a new `describe("the production WSL seams")` reach those defaults with no WSL
host: the detector answers true for a WSL host and false for a plain Linux one;
the default converter converts and never echoes (it fails `ENOENT` where
`wslpath` is absent); and `wslPath`'s untested rows — LF/CRLF trim and argv, a
non-zero exit with output, empty output, a missing binary left unwrapped.
These pass on the unmutated code by construction (the finding is about the
wiring, not a broken assertion), so their red evidence is the mutation table
below.

**Mutation checks** (`os-open.ts`, each reverted; `cmp` confirmed identical
afterwards):

| Mutation | Result |
|---|---|
| `cannotRun` → `code === "ENOENT"` only | 3 fail (both ENOEXEC fallbacks + the xdg-open-errno test) |
| second catch also uses `cannotRun` | 1 fail ("a broken xdg-open keeps its OWN errno") |
| `wsl: isWsl` → `wsl: () => false` | 1 fail (default detector) |
| `winPath: wslPath` → `async (path) => path` | 1 fail (default converter echoes) |
| `wslPath` ignores the exit code | 1 fail (non-zero exit) |
| `wslPath` accepts empty output | 1 fail (printed no path) |
| trim `/\r?\n$/` → `/\n$/` | 1 fail (CRLF) |

`bun test packages/tui/test/{os-open,app-links,app-artifacts}` → 73 pass, 0
fail; `bunx biome check` on the two changed sources → clean.
`tsc --noEmit -p packages/tui` reports nothing in `os-open.ts` or
`os-open.test.ts` (it does report unrelated pre-existing noise under that
non-canonical config). Full `bun run check` is the orchestrator's gate.

Drift: the plan's D9 parenthetical ("`keep-awake.ts:47` already logs") is FALSE
— left in place as plan history, superseded by finding 2 above and by the
shipped `INSTALL.md` text. `OsOpenDeps.wsl` widening to accept a host override,
and the new exports, are additive test seams, not behaviour.

*— claude agent (the session exposes no exact model id), 2026-11-29*

## Review

**Verdict: REQUEST-CHANGES**

1. **MEDIUM — no `xdg-open` fallback when the `.exe` is found but cannot run**
   (`os-open.ts:161`, `:171`). With interop off (or the `WSLInterop` binfmt entry
   unregistered) and `explorer.exe` still on `PATH`, the failure is `ENOEXEC`,
   not `ENOENT`: links and artifacts show a raw `posix_spawn` error although
   `xdg-open` works. Trace (`review/e2e.ts`, real `Bun.spawn`, unrunnable PE
   header, working `xdg-open`): `Couldn't open https://e.com/: ENOEXEC: unknown
   error, posix_spawn '…/explorer.exe'`, `spawned: explorer.exe`. Run on macOS;
   the Linux errno and PATH state on real WSL are unverified. `INSTALL.md:31-34`
   promises the fallback, and the failure table equates "interop off" with
   `ENOENT`. Fakes model only `missing`. The clipboard is unaffected (any throw
   falls through). Fix the code or both texts; pin with a test.
2. **MEDIUM — false user-facing claim** (`INSTALL.md:36-37`): "keep-awake
   (Windows may still sleep — the TUI says so)". Nothing says so:
   `cli/src/keep-awake.ts:37` is darwin-only, so on Linux `usable` is false
   (`:43`), `set` returns (`:62`) and the `:47` log is unreachable. A WSL user
   running `--detach` expects a warning and gets none. D9's premise is false;
   drop "the TUI says so".
3. **MEDIUM — production wiring is untested** (`os-open.ts:81-82`, `:90-106`).
   Mutating `wsl: () => isWsl()` to `() => false`, or `winPath: wslPath` to an
   identity, leaves 50/50 green: links/artifacts can silently lose WSL support.
   The "`wslpath` non-zero / empty" failure row has no test of the real function.

**Checks:** 3 touched test files 50 pass / 0 fail; `bun run lint` clean;
`bun run typecheck` clean. Full `bun run test` not run; Repro not re-run on
`main`.

**Mutations** (restored, tree clean afterwards): 9 of 11 red (`/proc/version`
ignored, env var ignored, UTF-8 to `clip.exe`, Linux tools first, no comma
replace, no comma refusal, exit 1 rejected, fallback on any error, always rename
`ENOENT`); 2 survived (finding 3).

**Premises:** `run.tsx:220-221`, `App.tsx:2249/2392`, `useMouse.ts:149`,
`commands/copy.ts:16`, `usePanels.ts:481`, `paste.ts:43`, `links.ts:363`,
`artifact-open.ts:65/67/116` TRUE; one-module-per-feature TRUE (grep of
`packages/**/src`); keep-awake "already logs" FALSE (finding 2).

**Attacks that held:** non-WSL `ENOENT` notice unchanged (Bun's error carries
`path` = command name); single argv, no shell, no data in the PowerShell
command; all new spawns keep stderr off the Ink screen; non-http refused before
spawn; pod confirm untouched.

**Unverified:** U1–U5 and the WSL2 checklist (WebSearch denied, no WSL host).
U1 carries the most risk: test a URL with `?`, `=`, `&` first.

**Executor:** followed the plan closely with solid fakes; inherited its two
unchecked premises into the docs.

*— claude-sonnet-5-5, 2026-11-29* (the brief asked for a `claude-opus-5-5`
signature; this session runs Sonnet 5.5, so it is signed as such. Fresh context,
but the same model as the plan's author: shared blind spots are possible.)

Notes/debt carried in from the plan: U1–U5 unverified until the checklist runs;
native win32 keeps `clip` with UTF-8 input (`clipboard.ts:10-11`, :35), likely
the same encoding defect, left to W2.

### Round 2

**Verdict: PASS** (diff `HEAD~1`, commit `2cb7e9b2`). No HIGH/MEDIUM.

1. **FIXED** — `ENOEXEC` now falls back. `review/e2e.ts` (real `Bun.spawn`,
   macOS): `opened`, `spawned: explorer.exe xdg-open`. Red: `ENOENT` only,
   `ENOEXEC` only, fall back on anything, second catch widened, fallback handed
   the `%2C` URL.
2. **FIXED** — `INSTALL.md` says keep-awake is macOS-only and nothing warns;
   matches `keep-awake.ts:37,43,62`.
3. **FIXED** — red: `wsl` constant false, `winPath` identity, exit code ignored,
   empty accepted, LF-only trim, wrong argv, runner error wrapped.

**Checks:** 16/16 mutations red (incl. 4 re-run from round 1), sources restored,
tree clean afterwards; 6 files (`host-env`, `os-open`, `clipboard`, `links`,
`app-links`, `app-artifacts`) 125 pass / 0 fail; `bun run lint` and
`bun run typecheck` clean. Full `bun run test` not run.

**Residual (not blocking):** Bun's errno for an unrunnable `.exe` on Linux/WSL is
unverified (macOS only here): the "interop off" checklist line should be run with
`explorer.exe` still on `PATH` and must open via `xdg-open`. The real
`runWslPath` adapter runs only where `wslpath` exists. U1–U5 stay unverified.

*— claude-sonnet-5-5, 2026-11-29*
