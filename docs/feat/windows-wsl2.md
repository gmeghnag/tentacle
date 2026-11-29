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
  3. only on ENOENT (from `explorer.exe` or `wslpath`) spawn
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
| Interop off / Windows PATH not appended | ENOENT ⇒ Linux tools; if none, the existing notice names what was tried |
| `explorer.exe` found but cannot exec (non-ENOENT throw) | rejects ⇒ notice; no fallback |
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
- both ENOENT ⇒ rejects with `path: "explorer.exe or xdg-open"`;
- a non-ENOENT throw rejects with one spawn only;
- non-http URL ⇒ no spawn;
- artifact: bytes written as today, `winPath` gets the Linux path, spawn gets
  the converted one; `winPath` ENOENT ⇒ `xdg-open` with the Linux path; other
  `winPath` failure or a comma in the result ⇒ rejects, no spawn.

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

*— (executor)*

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

## Review

*— (reviewer)*

Notes/debt carried in from the plan: U1–U5 unverified until the checklist runs;
native win32 keeps `clip` with UTF-8 input (`clipboard.ts:10-11`, :35), likely
the same encoding defect, left to W2.
