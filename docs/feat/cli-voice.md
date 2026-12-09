# feat/cli-voice — One voice outside the chat: `say.ts` + the main/exit lines

> **Status:** implementation (APPROVED — details delegated by the owner, decisions below)
> **Branch:** `feat/cli-voice`
> **Size:** M · **Blast:** cross-module · **Suited:** strong model (opus) executes; fresh-context Review (it sets the module tasks 3–4 and `cli-voice-json` build on)
> **Changelog:** `changelog.d/cli-voice.changed.md`

## Context

*— claude-opus-5-5, 2026-12-09*

Task 1 of `docs/eval/output-surfaces-audit.md` «### Proposed tasks». The audit found
eleven ways to say «error», four for «warning», a blank line before some errors,
two greys chosen by file, commands written three ways and ids three ways
(«### Inconsistencies» 1–9). The owner decided («### Owner decisions», 2026-12-09):

- **Variant A**: `Error · …` / `Warning · …` / grey info in the shell; the `○` ring only in chat.
- **`Error ·` only outside the chat** (a command that did not happen, exit ≠ 0).
- **Always drop superfluous information**: keep only what the reader needs to
  understand or act; no repeated subject, no internal ids/paths/class names unless
  they are the thing to act on, no restating the command just typed. When in doubt, cut.
- **JSON output** comes next (`feat/cli-voice-json`, same module): one object per
  message with `level`, a STABLE `code`, `what`, `why`, `errno`, `next`, `exit`.
  So this task must already make every call carry `level` + `code`, so the JSON
  renderer is added without touching a call site.
- Exit codes (Q3) are `fix/exit-codes`; the daemon log (Q4) is
  `feat/cli-voice-pod-daemon`; the failed-tool glyph (Q5) is dropped — **no `✗`**.

Writing rules (eval «### The proposal» + «Regole di scrittura» of the mockup):
no `[tag]`, the subject goes in the sentence · fatal = `Error · Couldn't <verb> <what>`,
then `  ⎿ <why>`, then the dim command · usage error = `Error · …` + dim `usage: …` ·
warning = `Warning · <what>` + `  ⎿ <why>` · info = grey sentence, capital first, no
full stop · how-to-resume = ONLY the command, dim, alone, last line; extra facts on
a separate grey line · no class names nor `Error:` in a detail; errno in parentheses
after the human sentence · commands bare, never in backticks · `·` joins facts ·
short id (8) in prose, full uid only inside a command · paths with `~`.

**Scope of this task:** the module, the lint ratchet, and the migration of
(a) every `[tag]` literal in `packages/cli/src/main.ts`, (b) the exit-line family:
`detach-line.ts`, the kept line (`engine-runtime.ts:697`), `[resume]`
(`session-resume.ts`, `tui-sessions.ts`, `connect-resume.ts`, `resume-hosted.ts`),
`[attach]` (`connect.ts`, `connect-keys.ts`, `connect-device.ts`), plus the two
pre-mount/exit lines printed through main: `[session] not saved`
(`session-saver.ts:358`) and the worker-start failure (`local-runtime.ts:1945`).
Subcommand modules (task 3), pod/engine/relay/daemon log and the one-shot trace
`render.ts` (task 4) are NOT touched. Exit codes are NOT changed.

**Repro** (capability missing). `packages/cli/src/say.ts` does not exist (Glob, 2026-12-09).
Today's lines, from the eval's real runs (2026-12-07, `docs/eval/output-surfaces-audit.md` «### Repro»):

```
tentacle --bogus                → 1  [error] unknown option --bogus\nusage: tentacle [-i] …
config dir is a file → ps       → 1  \n[config error] EEXIST: file already exists, mkdir '~/.config/tentacle'
tentacle pair --forget xyz      → 1  \n[pair error] no paired computer named 'xyz' — none yet: run `tentacle pair` …
```

Today's exit-line family in source (2026-12-09):

```
detach-line.ts:94     detached · session <uid> runs in the daemon for <cwd> (pid N) · back: tentacle attach <uid> · paired phones can follow it
engine-runtime.ts:697 [pod] <name> still running · removed when the run ends · tentacle attach <name>
tui-sessions.ts:179   [resume] session <uid> is hosted by tentacle daemon — resume it with: tentacle --resume <uid>
connect.ts:497        [attach] N queued messages stay on the daemon in session <short>
```

The executor re-runs `bun packages/cli/src/main.ts --bogus` with `HOME` pointed at
`.tentacle/tmp/cli-voice/home` on current `main` before any edit and pastes the output
under Execution (the planner's shell could not run it).

## Implementation

*— claude-opus-5-5, 2026-12-09*

**APPROVED** (owner delegated the details; no choice below weakens an AGENTS §7 rule —
the field sanitising in D5 strengthens the untrusted-text rule).

### Load-bearing assumption

**Every migrated call site can reach the stderr's colour decision as a plain boolean,
and `main`'s tests already drive it**, so a pure string builder is enough — no new
writer, no new seam. Proven:

- `main` computes `errTerm = io.err ? NOT_A_TERMINAL : termOf(process.stderr)` and
  `colour = io.colour ?? errTerm.colour` once (`packages/cli/src/main.ts:907,912`).
- `termOf` gives `colour: tty && !env.NO_COLOR` (`packages/cli/src/streams.ts:36-45`);
  an injected sink is never a terminal (`streams.ts:28-31`), so tests get no escapes
  unless they pass `io.colour` (`main.ts:783-785`, `CliIO.colour`).
- Exit commands are already dimmed off that boolean (`main.ts:3123,3532,3566`, `dimIf`,
  `streams.ts:49-51`), and pod info off the same (`main.ts:913`, `styleInfo`,
  `run-ui.ts:29-36`). So the colour decision exists at every site; `say.ts` only
  consumes it.

### Preconditions

- **§7 «never write raw to the terminal while Ink owns it»**: all migrated lines are
  written pre-mount or after unmount through the existing sinks (`err`, `deps.write`,
  `notice`): e.g. `main.ts:906`, `connect-device.ts:427`, `connect-keys.ts:189`.
  `say.ts` returns strings only; no call site gains a write it did not have.
- **§7 pod-not-trusted / untrusted text**: pod- or daemon-supplied text is already
  passed through `untrustedText`/`oneLine` at the sites (`untrusted-text.ts:12-15`,
  `detach-line.ts:87-90`, `main.ts:3213`, `resume-hosted.ts:125`). Kept as is.
- Multi-line `why` exists: `connectErrorText` keeps the indented lines of a
  `MissingComputerError` (`connect-device.ts:343-355`); `workerStartFailureText` is
  four lines (`local-runtime.ts:1941-1949`). The renderer must handle multi-line `why`.
- `noticePlainText` = `headline — detail` (`core/src/notice.ts:59-61`), used by the
  `[resume]` warnings (`session-resume.ts:187,239,327`, `tui-sessions.ts:161`).
- No script, app or TUI source greps these tags (Grep over `scripts/`, `apps/relay`,
  `apps/apps-host`, `apps/mobile/src`, `packages/tui/src`: no hit, 2026-12-09). Only
  `packages/cli/test/*` pins them (166 matches in 33 files) — that is the test churn.
- `[hook]` / `[background]` / the one-shot trace tags are model-facing or task 4
  (eval «### Risks»): not renamed here; the ratchet's baseline carries them.

### Design

**D1 — `packages/cli/src/say.ts`, pure (no I/O, no `process`).** Two layers, so a
second renderer (JSON) never touches a call site:

```ts
export type SayCode = (typeof SAY_CODES)[number];   // closed union: a typo is a type error
export const SAY_CODES = ["usage.invalid", "config.load_failed", "resume.not_found", …] as const;

export type Message =
  | { level: "error"; code: SayCode; what: string; why?: string; errno?: string;
      usage?: string; next?: string; exit: 1 | 2 | 130 }
  | { level: "warning"; code: SayCode; what: string; why?: string; errno?: string; next?: string }
  | { level: "info"; code: SayCode; text: string }
  | { level: "command"; code: SayCode; command: string }
  | { level: "progress"; code: SayCode; text: string }
  | { level: "log"; code: SayCode; event: string; fields: Readonly<Record<string, string | number>>; at: Date };

// builders → data (pure modules like detach-line return Message[]):
export const msg = { error, warning, info, command, progress, log };
// a Voice renders data → string; call sites write what it returns:
export interface Voice {
  render(m: Message | readonly Message[]): string;
  error(code, parts): string; warning(code, parts): string; info(code, text): string;
  command(code, cmd): string; progress(code, text): string; log(code, event, fields, at): string;
}
export function createVoice(opts: { colour: boolean }): Voice;   // `format: "json"` added by cli-voice-json
export function whyOf(error: unknown): { why: string; errno?: string };
```

`main` builds ONE voice next to `colour` (`main.ts:912`): `const say = createVoice({ colour })`,
and passes it (or `colour`) to the family modules that already receive `colour`/a
writer. `exit` on an error carries the code the site returns TODAY (1 or 2); the
exit-code change is `fix/exit-codes`'s.

**D2 — text rendering** (each output ends with `\n`):

| level | text |
|---|---|
| error | `Error · <what>` · then `  ⎿ <why>[ (<errno>)]` · then dim `usage: <usage>` · then dim `<next>` |
| warning | `Warning · <what>` · then `  ⎿ <why>[ (<errno>)]` · then dim `<next>` |
| info / progress | dim `<text>` (progress: the caller's text ends with `…`) |
| command | dim `<command>` alone |
| log | `HH:MM:SS <event> k=v …` (local time of `at`, no colour; migrated by task 4) |

Colour (only when `colour`): the WORD `Error` bold red (`\x1b[1;31m…\x1b[22;39m`), `Warning`
bold yellow (`\x1b[1;33m…`); dim = `\x1b[2m…\x1b[22m` (same as `dimIf`). The word carries
the kind; hue only reinforces it. With `colour` false: zero escape bytes. No blank line
before an error. A multi-line `why` keeps `  ⎿ ` on its first line and indents the
others by 4 spaces. An empty `why`/`usage`/`next` prints no line.

**D3 — `whyOf(error)`**: message of an `Error` (else `String(x)`); if `error.code` matches
`/^E[A-Z0-9]+$/` and the message starts with `<code>: `, strip that prefix and return
it as `errno` → `Couldn't load the config` / `  ⎿ file already exists, mkdir '~/.config/tentacle' (EEXIST)`.
Class-name stripping elsewhere is `fix/error-detail-clean`'s, not here.

**D4 — the lint ratchet** (`packages/cli/test/say-voice-lint.test.ts`): scan every
`packages/cli/src/**/*.ts`, drop `//` line comments and `/* … */` blocks, count string
literals opening with a tag — `/["'`]\[[a-z][a-z -]*\] /` plus the `` `[${…noun}] `` and
`\n[` forms of the eval sweep — per file, and compare to a committed `BASELINE` map
(`file → count`). It fails when a file's count is ABOVE its baseline or a file not in
the map has any (the message names file:line and says «use say.ts»), and also when a
count is BELOW (the message says «lower the baseline»), so the ratchet only tightens.
`main.ts` and every migrated family file are at 0, i.e. absent from the map.

**D5 — field hygiene in the renderer**: every field has C0/C1 controls except `\n`
removed (ESC included), so no field can inject SGR or move the cursor; the only
escapes in the output are the renderer's own. A `\n` is kept only in `why` (D2);
in `what`/`text`/`command`/`next` it becomes a space. This adds to, never replaces,
the sites' `untrustedText`.

**D6 — the migrated lines** (wording under the owner's «drop superfluous» rule):

| Today | Becomes |
|---|---|
| `[error] <problem>\nusage: …` (main.ts, ~35 sites) | `Error · <problem>` + dim `usage: …` (code `usage.invalid` for parser errors; a distinct code per distinct check, e.g. `usage.model_alias`) |
| `\n[config error] <raw>` (`main.ts:1485`) | `Error · Couldn't load the config` / `  ⎿ <why> (<errno>)` |
| `\n[attach error] …` / `\n[pair error] …` / `\n[daemon error] …` | `Error · Couldn't attach` / `Couldn't pair` / `Couldn't start the daemon` + `  ⎿ <why>` |
| `[config error] <name> was started with profile …` (`main.ts:2777,2806`) | `Error · Couldn't load profile <p> of <name>` / `  ⎿ <why> · pass --profile to choose one` |
| `[skills]`/`[hooks]`/`[packages]`/`[agents] <line>` (`main.ts:1818-1843`) | info (grey) `<line>`, subject already in the line; else `Skills · <line>` |
| `[mcp] server "<n>" failed to connect: <m>` (`main.ts:3570`) | `Warning · Couldn't connect MCP server <n>` / `  ⎿ <m>` |
| `[remote] <phase>` / `[session] still saving <ids>…` | progress `<Phase>…` / `Saving session <short>…` |
| `[remote] session on the daemon` (`main.ts:3249`) | info `Session on the daemon` |
| `detached · session <uid> runs in the daemon for <cwd> (pid N) · back: tentacle attach <uid>[ · paired phones can follow it]` | info `Detached · the session runs in the daemon[ · paired phones can follow it]` + command `tentacle attach <uid>` (cwd and pid dropped: the reader is in that folder and acts through the command) |
| `detached · <workload> stays · back: tentacle attach <name>` | info `Detached · <workload> stays` + command `tentacle attach <name>` |
| `[pod] <name> still running · [removed when the run ends · ]tentacle attach <name>` | info `<name> still running[ · removed when the run ends]` + command `tentacle attach <name>` |
| `[resume] session <uid> is hosted by tentacle daemon — resume it with: tentacle --resume <uid>` | `Error · Session <short> is hosted by the daemon` + command `tentacle --resume <uid>` as `next` |
| `[resume] session "<id>" is unreadable: <r> (<file>); not starting — fix or remove the file, or run without --resume` | `Error · Couldn't resume session <short>` / `  ⎿ <r> · fix or remove <~file>` («not starting» and «run without --resume» dropped: the error already says it did not start; the path stays, it is the thing to act on) |
| `[resume] no session "<id>"; starting fresh` | info `No session <short> · starting a new one` |
| `[resume] <id> — <title>` | info `Resuming <short> · <title>` |
| `[resume] <notice>` | warning `Warning · <headline>` / `  ⎿ <detail>` |
| `[attach] warning: --insecure-skip-tls-verify skips …` | `Warning · TLS verification is off` / `  ⎿ the daemon's identity is not verified` (the flag just typed is not restated) |
| `[attach] error: <m>` (`connect.ts:111`) | `Error · Couldn't attach` / `  ⎿ <m>` |
| `[attach] N queued messages stay on the daemon in session <short>` | info `N queued messages stay on the daemon` (the command after it names the session) |
| `[attach] compare code <sas> — check the computer shows the same, then answer y there` | info `Compare code <sas> · check the computer shows the same, then answer y there` |
| `[attach] <key-store notice>` / `the key was not removed` | warning `Warning · …` / `  ⎿ <why>` |
| `[session] not saved: <id10> — <e> (any file on disk is from an earlier save)` | `Warning · Session <short> not saved` / `  ⎿ <e> · the file on disk is from an earlier save` |
| `workerStartFailureText` (4 lines) | `Error · Couldn't start the local agent` / `  ⎿ worker <phase>: <reason>` / `    Check Bun >= 1.4.5 (bun --version) or reinstall (tentacle update)` / `    Details: <~log>` |

Exact wording per site is the executor's under these rules; every message gets a
`SayCode` named `<area>.<snake_case>` and the D6 row is the template.

#### Orchestrator decisions

- **OD1 — one grey.** Info, progress, usage and command all use SGR 2 (dim, `dimIf`),
  not ESC[90m. *Recommended:* the owner already chose dim for the exit command; two
  greys was inconsistency 9. `styleInfo` (ESC[90m) stays for the pod lines until task 4
  moves them.
- **OD2 — codes are a closed union in `say.ts`** (`SAY_CODES as const`). *Recommended:*
  a typo fails `tsc`; renames show as a diff of one array, pinned by a test.
  (Alternative: free strings + a registry test — weaker, a typo passes the compiler.)
- **OD3 — builders return data; one `Voice` renders.** *Recommended:* pure modules
  (`detach-line.ts`, `session-resume.ts`, `connect-resume.ts`, `local-runtime.ts`'s
  text) return `Message[]` instead of strings, so `cli-voice-json` only adds a renderer.
- **OD4 — `exit` required on `error`, value = today's.** *Recommended:* the JSON task
  needs it at the call site; `fix/exit-codes` edits the values. The JSON task adds a
  test that the field equals the returned code.
- **OD5 — the ratchet is exact-count per file.** *Recommended* over a global count:
  a file cannot trade one removed tag for one new one; and a lower count forces the
  baseline down.
- **OD6 — the short id is `shortId`** (8 chars) wherever a session is named in prose;
  the full uid only inside a command (mockup rule 6).
- **OD7 — `⎿` and `·` also when not a TTY.** They are characters, not colour; JSON
  is the machine form.

### Files

In dependency order (cli only; no protocol, daemon, client or tui change):

1. `packages/cli/src/say.ts` — new (D1–D3, D5).
2. `packages/cli/test/say.test.ts` — new.
3. `packages/cli/test/say-voice-lint.test.ts` — new (D4), with the baseline map.
4. `packages/cli/src/detach-line.ts` — `detachedLine` → `Message[]`.
5. `packages/cli/src/session-resume.ts`, `tui-sessions.ts`, `connect-resume.ts`,
   `resume-hosted.ts` — `[resume]` lines → `Message`s.
6. `packages/cli/src/connect.ts`, `connect-keys.ts`, `connect-device.ts` — `[attach]`.
7. `packages/cli/src/engine-runtime.ts` — `keptLine` (`:696-697`) → info + command.
8. `packages/cli/src/session-saver.ts:358`, `local-runtime.ts:1941-1949`.
9. `packages/cli/src/main.ts` — the voice at `:912`; every `[tag]` literal; the dim
   exit commands at `:3123,3532,3566` through `say.command`.
10. Tests pinning the old strings (`main.test.ts`, `detach-line.test.ts`,
    `session-resume.test.ts`, `tui-sessions.test.ts`, `connect*.test.ts`,
    `engine-runtime.test.ts`, `session-saver.test.ts`, `output-streams.test.ts`, …) —
    updated FIRST to the new text (red), then the source.
11. `changelog.d/cli-voice.changed.md` — one bullet: terminal errors, warnings and
    hints outside the chat drop `[tag]` prefixes for `Error · …` / `Warning · …` and
    a dim command; scripts should rely on the exit code, not stderr text (a JSON form
    is coming).

### Failure modes

- **Not a TTY / `NO_COLOR` / injected sink** → `colour` false → zero escapes (pinned).
- **Hostile field text** (a pod name or daemon message with `ESC[`, `\r`, `\n`) →
  D5 strips controls; a `\n` in `what` cannot forge a second `Error ·` line (pinned).
- **Empty field** (`why: ""`, `next: undefined`) → no empty `⎿` line (pinned).
- **Multi-line `why`** (MissingComputerError, worker failure) → indented, every line
  under the message (pinned).
- **A tag reintroduced by a later task** → the ratchet fails naming file:line.
- **A tag inside a comment or a model-facing string** → comments are stripped; model
  tags stay in the baseline (no blind rename, eval «### Risks»).
- **Ink owns the terminal** → no new writer; `[remote]`/`[session]` lines keep their
  current timing (pre-mount / post-unmount) — the voice only changes the text.
- **Scripts grepping `[error]`** → user-visible break by design; the changelog
  fragment says so; exit codes unchanged in this task.
- **Order of exit lines** → the command stays the LAST line (one-shot: first, as today,
  `main.ts:3566`); pinned by `main.test.ts`.

### Tests

Red first: create `say.ts` with the exported signatures returning `""` so the tests
fail on assertions, not on an import (AGENTS §4).

- `say.test.ts` — per level, `colour: false`: the exact text (no escape byte: assert
  `!/\x1b/.test(out)`); `colour: true`: `Error`/`Warning` wrapped in bold+hue, dim on
  usage/next/info/command; multi-line `why`; empty fields; D5 control stripping
  (`what: "a\x1b[31mb\nError · x"` renders one line, no ESC); `whyOf` on an
  `EEXIST` error and on a plain string; `log` with a fixed `Date` → `HH:MM:SS`;
  `SAY_CODES` unique and matching `/^[a-z]+(\.[a-z_]+)+$/`, pinned against a literal
  copy (a rename is a visible test edit).
- `say-voice-lint.test.ts` — red on today's tree (main.ts and the family files above
  their 0 baseline); a mutation check: add one `"[x] "` literal in a scratch copy of a
  file's text fed to the scanner function → fails; a comment with `` `[resume]` `` → passes.
- Updated existing tests pin the new lines at the boundary (`main(argv, { err })`
  captures): `--bogus` → `Error · unknown option --bogus` + `usage: …`, exit 1
  unchanged; the detach and kept lines end with the bare command; `--resume` of a
  hosted session → `Error · …` + the command.
- Non-vacuity (§9): revert the `say.error` word to `[error]` → the main tests fail;
  break D5 → the hostile-field test fails.

## Execution

*— claude-opus-5-5, 2026-12-09*

**Load-bearing check (re-run, holds):** `main.ts:907,912` compute `errTerm`/`colour` once;
`termOf` = `tty && !NO_COLOR`, an injected sink is `NOT_A_TERMINAL` (`streams.ts:28-45`);
`dimIf` is SGR 2 (`streams.ts:49-51`). `main` builds `say = createVoice({ colour })` next to it.

**Repro on the base commit** (a scratch `bun test` in `.tentacle/tmp/cli-voice/`, since a
direct `bun main.ts` needed approval): `main(["bun","tentacle","--bogus"], { err })` →
`exit=1`, `"[error] unknown option --bogus\nusage: tentacle [-i] [--resume [uid]|--continue] …\n"`.
After: `"Error · unknown option --bogus\nusage: tentacle [-i] …"`, exit 1 (pinned in `main.test.ts`).

**As built, in order**
1. `packages/cli/src/say.ts` (new): `SAY_CODES` (closed, 55 codes), `Message`, `msg.*`,
   `createVoice({ colour })`, `whyOf`, plus two pure helpers the migration needed:
   `splitWhat` (a multi-line refusal → first line `what`, rest `why`) and `withSubject`
   (the diagnostics rule of D6). Red first: a stub returning `""` → 15/16 `say.test.ts`
   failing on assertions; then green.
2. `test/say-voice-lint.test.ts` (D4): red on the base tree (main.ts 43, every family
   file > 0), then a `BASELINE` of the files a later task owns.
3. Family modules: `detach-line.ts` → `Message[]`; `engine-runtime.ts` kept line via a new
   optional `deps.voice`; `session-saver.ts` `drain({ voice })`; `local-runtime.ts`
   `workerStartFailure()` → `Message` (+ its `[mcp]` line); `session-resume.ts`
   `lines` → `messages: Message[]`; `tui-sessions.ts` (`opts.voice`, `run.voice`,
   `savingMessage`); `connect-resume.ts` `line?: Message`; `resume-hosted.ts`
   (`deps.voice`); `connect.ts` (one `say` per `connectTui`, buffered sink holds
   `Message`s); `connect-keys.ts` / `connect-device.ts` (plain voice: their sink has no
   colour seam). Each slice's tests updated to the new text first where cheap (engine,
   saver, worker: shown red), else alongside.
4. `main.ts`: every `[tag]` literal except the 7 `[daemon]` log lines; the dim exit
   commands through `say.command`; `refuse()` helper for usage errors.
5. Changelog fragment `changelog.d/cli-voice.changed.md`.

**Drift from the Implementation (and why)**
- **Short id is 6 chars**, not 8: the repo's `shortSessionId` (`core/src/session-ref.ts:109`)
  is 6 — OD6 names `shortId`, which is it.
- **`main.ts` keeps 7 tags**: the `[daemon]` lines (`startStdioDaemon`, `onAudit`,
  `onError`, `onNotice`, model notice) are the daemon log — Q4, `feat/cli-voice-pod-daemon`.
  Baselined, not migrated. Likewise `engine-runtime.ts`'s other `[pod]` lines (task 4).
- **`connect.ts:111` peer error is a `Warning ·`, not `Error · Couldn't attach`**: it is
  non-fatal (the session ran on); the owner's rule keeps `Error ·` for a command that
  did not happen. `connect.ts`'s two `[config]` lines (not in D6) → `Warning · Couldn't
  read the config · …`.
- **Kept exit line goes to `log`, not `info`**: rendered by the voice (dim), so it must not
  pass through `styleInfo` (ESC[90m) a second time. `logKept` lost its `informational` flag.
- **Detached-daemon line**: `pickDaemon`/`readDaemonRecords` no longer read at `/detach`
  (cwd and pid dropped per D6); imports removed.
- **Queued-messages line moved BEFORE its command** (the command is the last line, D6).
- **`launch-flags.ts`** (not listed) reads `ResumeResolution`: adapted with a plain render
  of `messages`; its own tags stay (task 3).
- **`relay.ts`, `attach-run.ts`, `oneshot-session.ts`** call `saver.drain()` without a
  voice: their unsaved lines are the new text, no colour (outside this task's files).
- **Ratchet scanner**: a `/*` inside a string (a glob in `main.ts`) blinded the plan's
  block-comment strip; it now strips only comments that open a line (pinned by a test).
- Python/heredoc edits were blocked in this shell: all edits by `Edit`/`sed`.

**Mutations (§9)**
- `say.ts` `word("Error")` → `word("[error]")`: `main.test.ts`+`say.test.ts` **18 fail**; reverted, green.
- `field()` → identity (D5 off): **3 fail** (hostile `what`, control stripping, colour escapes); reverted, 19 pass.
- A `"[resume] x"` literal appended to `detach-line.ts`: ratchet fails `detach-line.ts: 1
  tag literal(s), baseline 0 — use say.ts (lines 98)`; removed, green.

**Verification run here**: the 29 touched/covering test files — **695 pass, 0 fail**.
`biome check` on the 41 changed files: clean. `tsc -p packages/cli`: no error in a touched
file (that config's other errors are pre-existing, unrelated). Full gate: the orchestrator's.

## Review

*— claude-opus-5-5, 2026-12-09* (fresh context; same model family as the planner, different from the executor — deepseek)

**Verdict: APPROVE-WITH-NITS** (no HIGH/MEDIUM).

**Gate.** `bun run lint` clean; `bun run typecheck` exit 0; touched files (13) 423 pass / 0 fail.
Full `bun run test` twice: 26296 pass · 24 skip · 6 fail — all 6 are spawn/timeout tests
(`docker/ssh-dialer`, `cli/serve-start` RA4, `cli/signal-owner-main` SIGTERM), untouched by the
diff; rerun in isolation 43 pass / 0 fail (load average ≈ 10 on a shared Mac). Mobile e2e not
run: no mobile, protocol or relay file in the diff.

**Mutations.** M1 D5 stripping off (`CONTROLS` no-op) → say.test 3 fail. M2 `Error` word →
`[error]` → main.test 13 fail. M3 connect.ts way-back command moved BEFORE the queued line →
connect.test 45 pass (survives, nit 2). All reverted; `git status` clean.

**Attacks tried.** (1) hostile field text (ESC, C1, `\r`, `\n` in `what`) — stripped, pinned.
(2) §7 Ink-owns-terminal: every migrated write is the same sink at the same moment (pre-mount
or post-unmount); `plain.finish` path still `process.stderr.write` after unmount as before.
(3) other paths to the kept line: the `/move` hop (`hop-targets.ts:656,663`) routes `log`
through `notify(info(untrustedText(line)))`, which flattens the new two-line render — nit 1.
(4) privacy scan of the diff (IPs, user/host names, key paths): none. (5) exit codes: each
`refuse`/`say.error` `exit` equals the returned value at its site.

**Nits.**
1. `engine-runtime.ts:700-708` + `hop-targets.ts:656` — in a hop the kept notice now reads
   `pod-x still running tentacle attach pod-x` (no separator; was `… · tentacle attach …`).
2. `connect.ts:515-525` — "command stays last" after the queued line is not pinned by a test (M3).
3. `say.ts:152-156` `lines()` trims each line, so a `MissingComputerError` candidate list loses
   its own indent (re-indented by 4); acceptable, unlike the plan's "indents kept" wording.

**Holds.** D1–D5 as planned; drift (main.ts keeps the 7 `[daemon]` log lines) is documented and
in the ratchet baseline. **Executor:** scope respected, tests updated at the boundary, honest
about not running the full gate.
