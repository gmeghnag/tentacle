# feat/cli-voice-subcommands — The subcommands speak through `say.ts`

> **Status:** implementation (APPROVED — details delegated by the owner, decisions below)
> **Branch:** `feat/cli-voice-subcommands`
> **Size:** M · **Blast:** cross-module · **Suited:** Sonnet executes (eval task table); Review in a fresh context (scripts read the codes, and some exit codes change)
> **Changelog:** `changelog.d/cli-voice-subcommands.changed.md`

## Context

*— claude-opus-5-5, 2026-12-09*

This is task 3 of `docs/eval/output-surfaces-audit.md` «### Proposed tasks». It builds on
`feat/cli-voice` (`say.ts`, the tag ratchet), `feat/cli-voice-json` (the JSON renderer and its
stable codes) and `fix/exit-codes` (0/1/2/130). All three are merged.

These subcommands still speak in the old voice: `config`, `explain`, `logs`, `rm`, `devices`,
`pair`, `update`, `voice`, `desktop`, `package` and `hooks`. The audit's table (eval §4) and
today's source show:

- **Six ways to say «error»:** `[error] …`, `[logs] …`, `[pair] …`, `[update error] …`,
  `[update] …`, the colon form `packages: …`, and a bare `usage: …` with no error line
  (`hooks-trust.ts:225`, `packages-cmd.ts:437`).
- **Two ways to say «warning»:** `[warn]` (`kept-cmd.ts:492`) and `[warning]`
  (`config-run.ts:799`). There is also a `[note]` (`desktop-cmd.ts:339`) and a `[notice]`
  (`config-run.ts:1021`).
- **Lines that end in a full stop**, unlike every other line: `[pair] cancelled.`,
  `[pair] not added.`, `Not reset.`, `Not removed.` and `not changed.`
  (`pair.ts:777,830,851,863`, `devices-cmd.ts:589`, `kept-cmd.ts:464`, `config-run.ts:718,1163`).
- **Commands in backticks**, e.g. `` see `tentacle ps` `` (`kept-cmd.ts:410`) and
  ``run `tentacle explain` `` (`explain.ts:444`, `config-run.ts:216`).
- **An `[error]` that exits 0:** `config list` with no file (`config-run.ts:917`, `:1017`).
- **In JSON mode none of these lines has a code.** They bypass `say`, so `jsonLines` wraps
  each one as `cli.text` (`docs/feat/cli-voice-json.md` D5). A script cannot tell
  «unknown key» from «file unreadable».

The ratchet still counts the old tags in these files (`packages/cli/test/say-voice-lint.test.ts:11-42`):
`config-run.ts` 30, `desktop-cmd.ts` 5, `devices-cmd.ts` 11, `explain.ts` 1, `kept-cmd.ts` 10,
`logs-cmd.ts` 39, `pair.ts` 21, `update.ts` 5 and `voice-cmd.ts` 5.

**Owner decisions** (eval «### Owner decisions», 2026-12-09), applied here:

- **Variant A:** `Error · …` / `Warning · …` / grey info. No `○` ring and no `✗` (Q5).
- **`Error ·` only for a command that did not happen** (exit ≠ 0).
- **Exit codes:** 0 done (including nothing to do), 1 failed, 2 for every usage error, 130 for
  every interruption (Ctrl+C or a «no» to a confirm).
- **JSON:** every message has a STABLE `code`.
- **Rule: always drop superfluous information.**

**Writing rules** (eval «### The proposal» and the mockup's «Regole di scrittura»):

- No `[tag]`: the subject goes in the sentence («Couldn't remove nosuch»).
- Fatal: `Error · Couldn't <verb> <what>`, then `  ⎿ <why>`, then the dim command.
- Usage error: `Error · …` plus a dim `usage: …`, exit 2.
- Warning: `Warning · <what>` plus `  ⎿ <why>`.
- Info: a grey sentence with a capital first letter and no full stop.
- No class names and no `Error:` in a detail. An errno goes in parentheses after the human
  sentence.
- Commands are bare, never in backticks. `·` joins facts. The short id (8 characters) goes in
  prose; the full uid appears only inside a command. Paths are written with `~`.

**Out of scope:**

- `ps`, `attach`, `daemon stop` and the engine, pod, relay and daemon lines. Those are task 4
  (`feat/cli-voice-pod-daemon`) or already in `main`.
- The TUI's own `/pair` view (`tui/src/pair-view.ts:67`). It is chat-side.
- Data on stdout: tables, `revoked: …`, `Paired '…'`, and `config list`'s rows.
- `packages-cmd.ts`'s `writeTrusted` listing (the commands a package will run). It is a list
  for the user to review, not a message.

**Repro.** The planner's shell could not run commands (approval needed). The executor runs this
script on current `main` before any edit and pastes its output under Execution. It is the
capability check: none of these lines is in the new voice yet.

```zsh
#!/bin/zsh
# .tentacle/tmp/cli-voice-subcommands/repro.sh — today's stderr of the task-3 subcommands
S=<repo>/.tentacle/tmp/cli-voice-subcommands
mkdir -p "$S/home/cfg"; cd <worktree> || exit 1
run() {
  print -r -- "\$ tentacle $*"
  env -i PATH="$PATH" HOME="$S/home" TENTACLE_CONFIG_DIR="$S/home/cfg" \
    bun packages/cli/src/main.ts "$@" 2>&1 >/dev/null | head -4
  print -r -- "→ exit ${pipestatus[1]}"
}
run config get nosuch.key; run explain nosuch; run rm nosuch; run hooks
run package bogus; run voice bogus; run desktop bogus; run update
run logs 'zz!'; run devices forget nosuch
run --json rm nosuch        # every line is a {"code":"cli.text",…} object today
```

Today's lines, quoted from source (2026-12-09):

```
config-run.ts:219  [error] unknown config key "k"\nrun `tentacle explain` to see the top-level keys      (exit 1)
explain.ts:448     [error] unknown config key "k"\nrun `tentacle explain` for the top-level keys          (exit 2)
kept-cmd.ts:410    [error] no kept container or pod named "x" — see `tentacle ps`
hooks-trust.ts:225 usage: tentacle hooks trust --list | --revoke <folder>
packages-cmd.ts:245 packages: <error>
update.ts:242      [update] this tentacle runs from source (version dev): … Update the checkout instead: git pull && …
logs-cmd.ts:294    [error] "zz!" is not a valid session id
pair.ts:777        [pair] cancelled.
```

## Implementation

*— claude-opus-5-5, 2026-12-09*

**APPROVED.** The owner delegated the details. No choice below weakens an AGENTS §7 trust rule:

- No new writer is added (§7 terminal rule).
- Pod- and daemon-supplied text keeps its `untrustedText`, and `say.ts` D5 strips controls on top.
- The `daemon --pair` path keeps `requireLive`.
- The exit-code changes (OD4) only re-label refusals. None of them turns a refusal into an action.

### Load-bearing assumption

**The ONE voice (`say`, which already follows the `--json` switch) is in scope at every
dispatch of these commands. Handing it down therefore reaches every site, with no new seam.**
Proven:

- `main` builds `say = createVoice({ colour, format })` at `packages/cli/src/main.ts:950`. That
  is before every dispatch below:
  - `update` (`:1326`), `explain` (`:1346`) and `config` (`:1371`, which already uses
    `say.error` at `:1378`).
  - `pair` and `devices` through `runDeviceCommands`, whose `io` already carries `say: Voice`
    (`main.ts:315`).
  - `package` (`:1636`), `voice` (`:1703`), `desktop` (`:1724`) and `hooks` (`:1741`).
  - `logs` (`:1800`) and `rm` (`:1919`, through `KeptDeps`).
  - `daemon --pair` (`:2115`, which already uses `say.warning` at `:2133`).
- In JSON mode `err` is wrapped (`main.ts:941`), so an object rendered by `say` passes through as
  it is. Every write in these modules already goes through `err`/`deps.err` (the grep in Context).
  No site writes to `process.stderr` directly.

### Preconditions

- **§7 «never write raw to the terminal while Ink owns it».** None of these commands mounts Ink.
  `daemon --pair` runs in the daemon, «no Ink here» (`main.ts:2111`). `say.ts` returns strings
  (`say.ts:1-14`). The only change is the text of writes that already exist.
- **§7 untrusted text.** Names a pod, a daemon or a registry supplies are already passed through
  `untrustedText` (e.g. `kept-cmd.ts:410`, `logs-cmd.ts:206`, `pair.ts:881`). They stay, and
  `say.ts`'s `field`/`lines` strip C0/C1 on top (`say.ts:154-169`).
- **The `usage` ⇒ exit 2 type** (`say.ts:96-103`): a message that carries a synopsis cannot
  declare exit 1. That is why the usage sites below are exit 2.
- **`exit-code.ts` holds `EXIT`** (`main.ts:957-961` uses `EXIT.usage`). The subcommands already
  return `EXIT.*` at the sites `fix/exit-codes` touched (`logs-cmd.ts:639`, `devices-cmd.ts:582,590`).
- **Helpers:**
  - `tildePath` (`pod-stderr-log.ts:97`) writes paths with `~`.
  - `shortId` (`connect-resume.ts:59`, which wraps `core/src/session-ref.ts:109`) gives the
    8-character session id.
  - `whyOf` (`say.ts:318`) splits out an errno.
  - `splitWhat` (`say.ts:295`) turns a multi-line refusal into `what` and `why`.
- **The guide test.** `say-codes-guide.test.ts` keeps `SAY_CODES` and the table in
  `docs/guide/scripting.md` «## Codes» equal in both directions. Every new code needs a row.
- **Tests that pin today's text:** 31 matches in 12 files, mainly `kept-cmd.test.ts` (9),
  `config-run.test.ts`, `logs-cmd.test.ts`, `main.test.ts` and `pair.test.ts`. No script, app or
  TUI source greps these tags. The only hit outside `cli` is the TUI's own `/pair` view
  (`tui/src/pair-view.ts:67`), which is out of scope.

### Orchestrator decisions

The owner delegated these choices. Each one below is the recommended option.

- **OD1 — how each command gets the voice.**
  - Commands that write through `deps.err` get a REQUIRED `say: Voice` in their deps:
    `devices-cmd`, `pair`, `kept-cmd` (`KeptDeps`), `logs-cmd`, `update`, `voice-cmd`,
    `desktop-cmd`, `packages-cmd` and `hooks-trust`.
  - *Recommended:* if a caller forgets it, `tsc` fails. A default text voice would silently
    downgrade JSON to `cli.text`, which is the failure the createVoice ratchet guards against.
    Tests pass `createVoice({ colour: false })`; the ratchet does not scan tests.
- **OD2 — pure functions return data; `main` renders.**
  - `ConfigRunResult` becomes `{ code: ExitCode; out: string; messages: readonly Message[] }`
    (it was `err: string`, `config-run.ts:178-182`).
  - `explainErrorText` becomes `explainError(result, opts): Message` (`explain.ts:431`).
  - `logs-cmd`'s `Resolution.message` and `resolveWord`'s refusal become `Message`
    (`logs-cmd.ts:284-286`, `:927`).
  - `main` (or `logsCommand`) renders them with `say.render`.
  - `main`'s sniffing for `'unknown config key "'` (`main.ts:1441`) becomes
    `messages.some((m) => m.code === "config.unknown_key")`. A stable code replaces a string
    match. This is the pattern `cli-voice` OD3 set.
- **OD3 — the level follows the exit.**
  - The command did not happen (exit 1 or 2): `Error ·`.
  - It happened with a caveat (exit 0): `Warning ·`.
  - A plain fact: info (grey).
  - A «no» to a confirm or a cancel: ONE grey info line, exit 130. This is the eval's
    «interrupted» row: the person chose this, so it is not shown as red. It uses the shared code
    `confirm.declined`. JSON shows `exit: null`, because the process exit is the truth.
  - So `config list` with no file (exit 0) becomes info, not `Error`.
- **OD4 — exit alignment where a site is plainly usage under `fix/exit-codes` O1** (the words
  were wrong; changing the command line fixes it). These sites still return 1 today, and the JSON
  `exit` must equal the real exit, so they become 2:
  - config: unknown key (`config-run.ts:219`), malformed key (`:226`), a secret on the command
    line (`:258`), «no value, stdin cannot be read» (`:542`), «needs a JSON object value» (`:600`),
    a badly typed value (`:671`), and `config docs <unknown key>` (`main.ts:1394`).
  - logs: `--connect` without a session id (`logs-cmd.ts:955`), and `--summary`/`--usage` with
    `--connect` (`:968`).
  - *Recommended:* `explain`'s unknown key is already 2 (`main.ts:1357`). One code,
    `config.unknown_key`, must have one exit. All other exits stay as they are today.
- **OD5 — shared codes only where a script reacts the same way** (`cli-voice-json` D3):
  - `usage.invalid`: every argv refusal of these commands (voice, desktop, hooks, package,
    devices).
  - `confirm.needs_yes`: «needs a terminal to confirm, or --yes», exit 2.
  - `confirm.declined`: a «no» or a cancel, exit 130.
  - Every other situation gets its own code. Codes are append-only: new ones are added at the
    END of `SAY_CODES`.
- **OD6 — `Error ·` already says nothing happened.** So these are dropped: «— nothing was
  changed», «nothing removed», «left it alone», «not starting», «its entry is kept», «(looked in …
  and …)», a turn id, and «version dev».
  - A fact about a PARTIAL effect is kept: «paired, but the daemon was not told», «installed but
    disabled by config», «the kept-index entry was not dropped».
  - A hint that is ONE command becomes `next` (dim, bare). A hint that is advice stays the last
    `why` line, with no backticks.
- **OD7 — the two data-shaped false positives stay in the ratchet baseline at 1.** They are
  `config-run.ts:1015` (a JSON array on stdout) and `pair-addresses.ts:117` (an IPv6 `[host]`).
  Each gets a comment that says so. *Recommended* over rewriting working data code to dodge a
  regex.

### Design

1. **`say.ts`.** Append the new codes (table below) to `SAY_CODES`. Nothing else changes: no new
   level and no change to the renderer.
2. **Each module from the Files list.** Replace every tag literal with a `say` call or a `msg.*`
   value, following the table. The exact words are the executor's, as long as they follow the
   writing rules and the template. The code and the level are fixed by the table.
3. **`main.ts`.**
   - Pass `say` down to every command named in OD1.
   - Render `runConfig`'s `messages` and `explainError` (OD2).
   - Replace the sniffing at `:1441`.
   - Apply the `main.ts:1394` exit (OD4).
4. **The guide.** Add one row per new code to `docs/guide/scripting.md` «## Codes».
5. **The ratchet.** Lower `BASELINE` (`say-voice-lint.test.ts:11-42`) to 0 for every in-scope
   file (removing its entry), except the OD7 pair at 1.

**Codes and templates.** `⎿` stands for `why`, `→` for `next` (the dim command).

| Code | Level · exit | Sites (today) | Template |
|---|---|---|---|
| `config.unknown_key` | error · 2 | `config-run.ts:219`, `explain.ts:448` (unknown key), `main.ts:1393` | `Error · Unknown config key <k>` ⎿ `did you mean a, b?` or `the top-level keys:` → `tentacle explain`; with the prompt hint: ⎿ `to send it as a prompt:` → `tentacle -- <words>` |
| `explain.not_found` | error · 2 | `explain.ts:448` (other errors) | `Error · <result.error>` ⎿ suggestions |
| `config.bad_key` | error · 2 | `config-run.ts:226` | `Error · <checked.error>` |
| `config.secret_on_argv` | error · 2 | `:258` | `Error · Refusing a secret on the command line` ⎿ `<which> would show in shell history and ps` · `or pipe it: printf '%s\n' "$KEY" \| tentacle config <leaf> -` → `tentacle config <leaf>` |
| `config.unreadable` | error · 1 | `:307,347,397` | `Error · Couldn't read <~path>` ⎿ why (errno) |
| `config.not_a_file` | error · 1 | `:319,385` | `Error · <~path> is not a regular file` |
| `config.write_failed` | error · 1 | `:470,504,749` | `Error · Couldn't write <~path>` ⎿ why (errno) |
| `config.plan_refused` | error · 1 | `:437` (`planRefusal`) | `Error · <error>` ⎿ details · hint |
| `config.no_stdin` | error · 2 | `:542` | `Error · No value` ⎿ `stdin cannot be read here · pass the value, or - for stdin` |
| `config.needs_object` | error · 2 | `:600` | `Error · <path> needs a JSON object value` → `tentacle config get <path>` |
| `config.bad_value` | error · 2 | `:671` | `Error · <key>: <typed.error>` ⎿ the empty-value line, or → `tentacle explain <key>` |
| `config.not_set` | error · 1 | `:698,892` | `Error · <key> is not set` (the path is dropped: there is only one file) |
| `confirm.needs_yes` | error · 2 | `config-run.ts:707-713`, `:1151-1154` (migrate, through the `refuse` helper at `:1145`), `devices-cmd.ts:580` | `Error · <what it would do> needs confirming` ⎿ `pass --yes, or run it in a terminal` |
| `config.changed_meanwhile` | error · 1 | `:769` | `Error · <~path> changed while editing` ⎿ `try again` |
| `config.world_readable` | warning · 0 | `:799` | `Warning · <~path> is readable by other users` ⎿ `it now holds a secret` → `chmod 600 <~path>` |
| `config.no_file` | error · 1 / info · 0 | `:865` (1) / `:917,1017` (0, OD3) | `Error · No config file at <~path>` / info `No config file at <~path> · showing the defaults` |
| `config.no_profile` | error · 1 | `:936,987` | `Error · No profile <p>` |
| `config.not_object` | error · 1 | `:999` | `Error · <~path> is not a JSON object` |
| `config.ignored_key` | info · 0 | `:1021` (`[notice]`) | info `<notice>` |
| `config.migrate_refused` | error · 1 | `:1122,1147` | `Error · Couldn't migrate <~path>` ⎿ `<error>` · details |
| `confirm.declined` | info · 130 | `config-run.ts:718,1163` (`not changed.`), `devices-cmd.ts:589`, `kept-cmd.ts:464`, `pair.ts:777,830,851,863` | `Not changed` / `Not reset` / `Not removed` / `Not paired` / `Pairing cancelled` |
| `rm.not_found` | error · 1 | `kept-cmd.ts:410` | `Error · Couldn't remove <name>` ⎿ `no kept container or pod by that name` → `tentacle ps` |
| `rm.ambiguous` | error · 1 | `:416` | `Error · <name> is ambiguous` ⎿ the list (`splitWhat`) |
| `rm.unreachable` | error · 1 | `:428` | `Error · Couldn't reach <label>` ⎿ reason |
| `rm.in_use` | error · 1 | `:450-451` | `Error · <label> is owned by a detached run` / `<label> <runningReason>` ⎿ `pass -f to remove it anyway` |
| `rm.stop_failed` | error · 1 | `:478` | `Error · Couldn't stop the detached run` ⎿ message |
| `rm.index_not_dropped` | warning · 0 | `:492` | `Warning · <label> removed, but its kept-index entry was not dropped` ⎿ why · `delete that file by hand` |
| `rm.failed` | error · 1 | `:500` | `Error · Couldn't remove <label>` ⎿ reason |
| `rm.not_kept` | error · 1 | `:505,531` | `Error · <label> is no longer a tentacle-kept <noun>` / `… names another workload` |
| `devices.registry_unreadable` | error · 1 | `devices-cmd.ts:336,448,525` | `Error · Couldn't read the device registry` ⎿ `<reason> (<~path>)` → `tentacle devices reset` (only where today's text offers it) |
| `devices.not_found` | error · 1 | `:464,484` | `Error · No paired device matches <word>` |
| `devices.ambiguous` | error · 1 | `:481` | `Error · <word> matches more than one device` ⎿ list · `name the project with --project <dir>, use an id prefix, or --all-projects` |
| `devices.write_failed` | error · 1 | `:495,535,546`, `pair.ts:874` | `Error · Couldn't write the device registry` ⎿ `<reason> (<~path>)` |
| `devices.disconnect_failed` | error · 1 | `:412` | `Error · Couldn't disconnect` ⎿ `<result.text>` |
| `pair.refused` | error · 1 | `pair.ts:503,556,565,579` | `Error · Couldn't pair` ⎿ the refusal |
| `pair.identity_unreadable` | error · 1 | `:509` | `Error · Couldn't read this computer's identity` ⎿ `<reason> (<~path>)` |
| `pair.name_ignored` | warning · 0 | `:517` | `Warning · --name ignored · this computer is already named <n>` ⎿ `tentacle devices reset makes a new identity` |
| `pair.bad_address` | error · 2 | `:546,551` | `Error · <address> is not an address a phone can dial` ⎿ `a ws(s) URL ending in /e2e` / `Error · Too many addresses · at most 8` |
| `pair.window_failed` | error · 1 | `:598` | `Error · Couldn't open a pairing window` ⎿ `<reason> (<~path>)` |
| `pair.offline` | info · 0 | `:661,684` | `No daemon runs in <~cwd> · the phone shows the project offline until one does` → `tentacle daemon` |
| `pair.expired` | error · 1 | `:785,901` | `Error · The code expired` → `tentacle pair` / `Error · The code expired before you answered` |
| `pair.no_terminal` | error · 1 | `:824` | `Error · A device is trying to pair` ⎿ `no terminal to confirm it` |
| `pair.replaced` | info · 0 | `:881` (stays on stdout, which is data) | `Removed the old entry <name> (<id>) · it needed pairing again` |
| `pair.daemon_not_told` | warning · 0 | `:888` | `Warning · Paired, but the daemon was not told` ⎿ `<reason> (<~path>)` |
| `update.source_build` | error · 1 | `update.ts:242` | `Error · Can't update a source checkout` → `git pull && bun install && bun run compile` |
| `update.not_writable` | error · 1 | `:340,345,362` | `Error · Couldn't replace <~execPath>` ⎿ `<~dir> is not writable` · (Windows) `run with write access, or reinstall with install.ps1` → (unix) the `sudo …` line |
| `update.failed` | error · 1 | `:459` | `Error · Couldn't update` ⎿ `whyOf(error)` |
| `voice.helper_missing` | error · 1 | `voice-cmd.ts:100` | `Error · Voice helper not found` ⎿ `searched: <~paths>` · `install: curl -fsSL tentacle.so/install \| sh (from source: bun run voice:build, or set voice.helperPath)` |
| `desktop.helper_missing` | error · 1 | `desktop-cmd.ts:103` | the same shape as `voice.helper_missing` |
| `desktop.setup_unconfirmed` | info · 0 | `:339` (`[note]`) | `Setup did not report both grants · checking the helper` |
| `usage.invalid` (existing) | error · 2 | `voice-cmd.ts:120-132`, `desktop-cmd.ts:271-278`, `hooks-trust.ts:225`, `packages-cmd.ts:437` | `Error · Missing argument` / `Unknown argument <a>` / `Unexpected argument <a>` + usage |
| `package.bad_source` | error · 1 | `packages-cmd.ts:245` | `Error · Couldn't install <arg>` ⎿ error |
| `package.git_failed` | error · 1 | `:269,391` | `Error · Couldn't clone <arg>` / warning `Warning · Couldn't update <n>` ⎿ git stderr (`update` loops on: status 1 at the end) |
| `package.invalid` | error · 1 | `:275` | `Error · <arg> is not a valid package` ⎿ error |
| `package.installed` | error · 1 | `:281-282` | `Error · <name> is already installed` → `tentacle package update <name>` |
| `package.disabled` | warning · 0 | `:295` | `Warning · <name> is disabled in your config` |
| `package.failed` | error · 1 | `:299` | `Error · Couldn't install <arg>` ⎿ `whyOf(error)` |
| `package.not_found` | error · 1 | `:342,366` | `Error · <dir.error>` |
| `package.not_git` | warning · 0 | `:372-374` | `Warning · <n> was not installed from git` → `tentacle package remove <n> && tentacle package install <path>` |
| `package.now_invalid` | warning · 0 | `:402-403` | `Warning · <n> updated but now invalid · skipped at session start` ⎿ error |
| `package.none` / `hooks.none` | info · 0 | `packages-cmd.ts:310,358`, `hooks-trust.ts:232` | `No packages installed` / `No stored project hooks decisions` |
| `hooks.not_found` | error · 1 | `hooks-trust.ts:253` | `Error · No stored decision for <~folder>` |
| `logs.bad_id` | error · 2 | `logs-cmd.ts:294,961` | `Error · <id> is not a valid session id` (+ `usage` at `:294`, where today's return is `EXIT.usage`) |
| `logs.no_session` | error · 1 | `:320,345,352-353` | `Error · No session yet in <~cwd>` / `Error · No session <short>` / `Error · Couldn't read session <short>` ⎿ `<reason> (<~file>)` |
| `logs.run_refused` | error · 1 | `:937,942` | `Error · <word> names a run at <places>, none of them live` ⎿ `say which with attach, or read its log by session id` → `tentacle ps` / `Error · Run <word> has no session yet` → `tentacle ps` |
| `logs.needs_id` | error · 2 | `:955-956` (OD4) | `Error · --connect needs a session id` + usage |
| `logs.file_only` | error · 2 | `:968-971` (OD4) | `Error · --summary reads this laptop's log file` ⎿ `for a daemon session, run it on that host` |
| `logs.file` | info · 0 | `:899,1003` | `<~file>` |
| `logs.older_segments` | info · 0 | `:1006` | `<n> older segment(s) not shown · a compaction or a context reset` |
| `logs.segment` | info · 0 | `:206,454` | `Showing the log's current segment · <reason>` / `The log was rewritten · showing the new segment` |
| `logs.following` | info · 0 | `:433,541,724,837,842` | `Following the file · committed events only` / `Watching <short> <where>` / `Reading <short> on <url>` / `Run <name> has ended · following its saved log` / `Run <name> (<engine>) · session <short>` |
| `logs.turn_running` | info · 0 | `:551` | `A turn is running` (the turn id is dropped) |
| `logs.unreachable` | error · 1 | `:493,695,852,858,862,886` | `Error · Couldn't reach <url\|name>` ⎿ why / `Error · Couldn't exec into <name>` ⎿ why |
| `logs.refused` | error · 1 | `:535,558,561,715,729` | `Error · Couldn't watch session <short>` ⎿ the refusal or error |
| `logs.no_engine` | error · 1 | `:845` | `Error · Can't dial a detached run` ⎿ `no engine access in this build` |
| `logs.unsupported_update` | warning · 0 | `:612` | `Warning · Unsupported update <type>` (mandatory: `Warning · Unsupported mandatory update <type>`) |
| `logs.daemon_newer` | error · 1 | `:617` | `Error · The daemon is newer than this tentacle` → `tentacle update` |
| `logs.closed` | info · 0 | `:637` | `Session <short> closed` |
| `logs.overflow` | error · 1 | `:642` | `Error · The watch overflowed` ⎿ `the stream is incomplete` |
| `logs.evicted` | error · 1 | `:646` | `Error · The watch was evicted` ⎿ `<MAX_WATCHERS_TEXT>` |

The executor may merge two rows that a script would handle the same way, or split one that hides
two reactions (D3). The codes in `say.ts` and the guide are the final record. If a site in the
table returns a different exit today than the table says, and OD4 does not cover it, keep
today's exit and record the site under Execution.

### Files

These are in dependency order. Only `cli` changes, plus docs: no protocol, daemon, client or tui
change.

1. `packages/cli/src/say.ts`: the appended codes.
2. `packages/cli/src/config-run.ts`: `ConfigRunResult.messages` (OD2) and every site.
3. `packages/cli/src/explain.ts`: `explainError` returns a `Message`.
4. `packages/cli/src/logs-cmd.ts`: `Resolution`/`resolveWord` return `Message`; every site; OD4.
5. `packages/cli/src/kept-cmd.ts`: `KeptDeps.say`.
6. `packages/cli/src/devices-cmd.ts`, `pair.ts` (and `pair-addresses.ts`: only the OD7 comment).
7. `packages/cli/src/update.ts`, `voice-cmd.ts`, `desktop-cmd.ts`, `packages-cmd.ts`, `hooks-trust.ts`.
8. `packages/cli/src/main.ts`: hand `say` down; render config and explain; `:1441` and `:1394`.
9. Tests, updated FIRST (red, see Tests): `say.test.ts` (the pinned code copy),
   `say-voice-lint.test.ts` (baseline), `config-run.test.ts`, `kept-cmd.test.ts`,
   `logs-cmd.test.ts`, `pair.test.ts`, `main.test.ts`, and the other test files that construct
   these deps (add `say`).
10. `docs/guide/scripting.md`: the code rows; the exit-2 note in «## Exit codes» if its wording
    needs `config`/`logs`.
11. `changelog.d/cli-voice-subcommands.changed.md`, one bullet. For example: **Subcommands speak
    the same voice.** `config`, `explain`, `logs`, `rm`, `devices`, `pair`, `update`, `voice`,
    `desktop`, `package` and `hooks` print `Error · …` / `Warning · …` and a dim command
    instead of `[error]`, `[logs]`, `[pair]`, `[update error]` and `packages:`, and each
    message has a stable code under `--json`. A bad config key or value, a secret on the
    command line, and `logs --connect` misuse now exit 2 (they were 1).

### Failure modes

- **A caller forgets `say`.** `tsc` fails (OD1). No silent text voice under `--json`.
- **A site missed.** The ratchet fails and names the file and line. A site written without a tag
  (e.g. `packages: …`, `usage: …`, `Not reset.`) is not seen by the regex, so the Tests below pin
  each such site explicitly.
- **`exit` differs from the real exit.** The JSON object would lie to a script. This is pinned
  per command (Tests): the object's `exit` equals the returned code. The `usage` type forbids 1
  with a synopsis.
- **Hostile text** (a device name, a pod name, a daemon refusal with ESC, `\r` or `\n`).
  `untrustedText` stays, and `say.ts` D5 strips controls. A `\n` in `what` cannot forge a second
  `Error ·` line. Pinned once, on a `devices` name.
- **Multi-line refusals** (ambiguous lists, migrate details, the helper-missing block) are `why`
  lines under ONE message, and ONE JSON object in JSON mode.
- **Stdout data stays data.** The `config list` rows, `revoked:`, `Paired '…'`, the `logs`
  events and `pair.replaced` (stdout today) keep their stream. Only stderr messages change
  shape. `pair.replaced` stays a plain stdout line (stdout is data and is never wrapped): it
  only gets the new wording, not a `say` call. Its code is listed for the guide's sake only if
  the executor moves it to stderr; otherwise drop the row and say so under Execution.
- **A «no» in JSON mode.** It cannot happen: in JSON mode `canAsk` is false (`cli-voice-json`
  D4), so the confirm takes the `confirm.needs_yes` path. Pinned for one command.
- **`daemon --pair`.** Pair lines are written into the daemon's stderr, the same writes as today.
  Task 4 may later frame that stream as `HH:MM:SS`; here only the words change.
- **Scripts that grep `[error]`, `packages:` or `[update error]`.** This break is by design. The
  changelog says so, and the exit codes (plus the JSON codes) are the contract.

### Tests

Red first, on the property: change each test's expected text or code first, see it fail on the
assertion (not on an import), then change the source.

- **`say.test.ts`:** the pinned literal copy of `SAY_CODES` gains the new codes at the end
  (append-only, a visible diff). Red until `say.ts` has them.
- **`say-voice-lint.test.ts`:** set every in-scope file to its target (0, or 1 for OD7) at the
  START. It is red on today's tree, naming each file, and green when each module is done. This
  is the migration's progress meter.
- **The guide test:** red until each new code has a row.
- **Per command, at its boundary** (deps with a captured `err`, plus `createVoice({ colour:
  false })`; and once with `format: "json"`):
  - `config`: unknown key → `Error · Unknown config key …`, then the dim `tentacle explain`;
    returns 2. `list` with no file → a grey info line and 0, with no `Error`. A «no» →
    `Not changed` and 130.
  - `explain nosuch` through `main` → the same code as `config` (`config.unknown_key`).
  - `rm nosuch` → `Error · Couldn't remove nosuch` / `  ⎿ …` / `tentacle ps`; 1.
  - `devices reset` with no ask → `confirm.needs_yes`, 2. A «no» → `Not reset`, 130, with no
    full stop.
  - `pair`: cancel → `Pairing cancelled`, 130. Expired → `Error · The code expired`, 1.
    Daemon not told → `Warning ·`.
  - `update` with version dev → `Error · Can't update a source checkout` plus the dim command; 1.
  - `voice bogus` / `desktop bogus` / `hooks` / `package bogus` → `Error · …` plus
    `usage: …`; 2.
  - `logs 'zz!'` → `logs.bad_id`, 2. `--connect` with no uid → 2 (OD4, red today: 1).
    Overflow → `Error · The watch overflowed`, 1.
- **JSON (main.test.ts):** `--json rm nosuch` → stderr is exactly ONE line,
  `code: "rm.not_found"` (not `cli.text`), and `exit` equals `main`'s return. The same for
  `--json config get nosuch.key` (`config.unknown_key`, 2) and `--json devices reset` with no
  terminal (`confirm.needs_yes`, and `ask` is never called).
- **Hostile field:** a device registry name holding `\x1b[31m` and `\nError · forged` → one
  `Error ·` line, no ESC byte.
- **No-tag sites** (the regex cannot see them): assert that `packages:`, a bare `usage:` with no
  `Error ·` line, and a trailing `.` on a decline never appear in the captured stderr of those
  tests.
- **Non-vacuity (§9):**
  - Revert one `kept-cmd` site to `[error] …`: the ratchet AND the `rm` test fail.
  - Drop `say` from one `main` hand-down: `tsc` fails.
  - Set `config.unknown_key`'s exit back to 1: the JSON exit test fails.

## Execution

### Fix round 1

*— claude-sonnet-5-5, 2026-12-09*

Review round 1 (HIGH: the branch held none of the planned work) was answered by implementing
the plan, in dependency order:

- `say.ts`: 80 codes appended at the END of `SAY_CODES` (the pinned copy in `say.test.ts` and
  one guide row each in `docs/guide/scripting.md`).
- Every module of Files 2–7 now speaks through `Voice`. `say: Voice` is REQUIRED in `PackagesCmdDeps`,
  `VoiceCmdDeps`, `DesktopCmdDeps`, `UpdateDeps`, `KeptDeps`, `DevicesDeps`, `PairOptions`,
  `LogsDeps` and the `hooksTrustCommand` io (OD1). `main.ts` hands `say` to each; `pair-feed.ts`
  (the TUI's `/pair`) passes a plain `createVoice({ colour: false })` built as `const chatVoice =`.
- `ConfigRunResult` is `{ code, out, messages }` (OD2); `explainErrorText` became
  `explainError(result, { promptWords? }): Message`; `logs-cmd`'s `Resolution` and `resolveWord`
  carry a `Message`. `main` renders them. The `'unknown config key "'` string match is gone: the
  prompt hint keys on `m.code === "config.unknown_key"`.
- OD4 exits are 2: unknown/malformed key, a secret on argv, no-stdin, needs-object, bad value,
  `config docs <unknown>`, `logs --connect` without an id, `--summary/--usage` with `--connect`.
- Ratchet: baselines removed for all in-scope files; `config-run.ts` stays at 1 (the stdout JSON
  array, OD7) and `pair-addresses.ts` at 1 (IPv6 `[host]`), each with a comment.
- New tests `packages/cli/test/cli-voice-subcommands.test.ts` (11): text and `--json` through `main`
  (`rm`, `explain` vs `config`, `config list` with no file, usage errors for voice/desktop/hooks/
  package, `logs 'zz!'`, a «no» without a full stop, a hostile word, JSON `exit` = returned exit).
  Existing tests were moved to the new voice; the 10 `config` tests that asserted exit 1 for what
  is now a usage error assert 2.

**Drift from the plan (recorded, not hidden):**

- **Red-before-green was not done in order.** The implementation came first because the branch was
  empty; the tests were then updated. Non-vacuity is shown by mutation instead (below). The
  ratchet baseline test is the one that was red on the old tags until each module moved.
- `pair.replaced` is dropped as a code: the line stays on STDOUT as plain data, only reworded.
- Added `config.no_settings` (info) for the untagged `no settings in …` line of `list --set`.
- `package.now_invalid` is a warning but `update` still returns 1 after it (today's exit kept).
- `config set` of an empty secret from the prompt returns 1 (`config.plan_refused`), as today.
- `pair.bad_address` returns 2 (the table), not the 1 it returned before.
- In `--json` mode an injected test `ask` is still honoured (it is a test seam); the `needs_yes`
  road is pinned with no `ask`.

**Mutations (each reverted):**

1. `config.unknown_key` returned `code: 1` instead of 2 → `cli-voice-subcommands.test.ts`
   (`explain and config say the SAME thing…` and `--json config get nosuch.key`) fail.
2. `kept-cmd` `rm.not_found` reverted to `[error] no kept container…` → the `rm` JSON test, the
   text test, the ratchet (`kept-cmd.ts: 1 tag literal(s), baseline 0`) and two `kept-cmd` tests fail.
3. `say` dropped from the `update` hand-down in `main.ts` → `tsc -p packages/cli`:
   `main.ts(1342,7): error TS2345` (property `say` missing).

**Gate evidence (narrow, as instructed):** the 21 cli test files that touch these commands pass
(618 tests, one explain-main expectation moved afterwards and re-run green); `biome check` is clean on
`packages/cli` and `docs`; `tsc -p packages/cli` shows no error in any file of this change (the
errors it prints are in files this change does not touch). **Unverified:** the full gate
(`bun run check`) is the orchestrator's script.

### Fix round 2

*— claude-sonnet-5-5, 2026-12-09*

Review round 2 HIGH (`logs-watch.test.ts`, 4 failures) fixed in the test only; production code unchanged.
- `Watching` capitalised in the wait and two assertions (the new say wording).
- `--connect` with no uid, and `--summary` with `--connect`: both are usage errors, so exit 2 (OD4), not 1.
- Prefix tests: the line now shows the short id (`docs/feat/session-short-id.md`), so they assert the 8-char id and that the other session's is absent. The scripted-daemon test also captures the `session/log` `sessionId` and asserts it equals the FULL uid.
- Red: 4 fail before; green: 18 pass after. Mutation (`uid = uid.slice(0, 8)` in `logs-cmd.ts`) → 3 fail; reverted, tree clean except the test file.

## Review

*— claude-opus-5-5, 2026-12-09 (fresh context; same model family as the plan's author)*

**Verdict: REQUEST-CHANGES.** The branch holds none of the planned work.

1. **HIGH: Execution is missing.** `git diff main...HEAD` touches only this doc and
   `apps/mobile/test/pairing-e2e.test.ts:736`. None of Files 1–11 changed: no `say.ts` codes,
   no `say` handed down, no ratchet targets, no tests, no `changelog.d` fragment. Execution is
   still `*(empty.)*`. Merging this would close the task with no feature.
2. Low: the gate fix itself (`pairing-e2e.test.ts:736`, `1` → `130`) is correct. `runPair`
   returns 130 for a decline (`packages/cli/src/pair.ts:488`). Mutation: putting main's `1` back
   makes the test fail (`Expected: 1, Received: 130`); the tree was restored byte-identical.
   Its comment `:735` says "declined/expired", but an expired code returns 1 (`pair.ts:786`, `:903`).

**Gate:** typecheck clean; lint clean (3489 files). The touched file passes 14/14.
`bun run test` ran under load average ≈11 and showed 7 fail and 2 errors, all subprocess or
signal timeouts (`ssh-dialer`, `terminal-exit-net`, `e2e-remote`, …). Both re-run files pass
26/26 on their own, and none is in the diff.

**Attacks:** I checked the old expectation against main (it is red there, so the fix is
needed). I scanned the added lines for private data and found none. I checked whether the
1.5 s ttl race could now flip the exit code to 1: that would also change the asserted reason,
so the risk is not new.

**Executor:** fixed a gate failure in scope (main has been red since `fix/exit-codes`), then
stopped before implementing the plan.

### Round 2

*— claude-opus-5-5, 2026-12-09 (fresh context; a different model from the Sonnet executor)*

**Verdict: REQUEST-CHANGES.** Round 1's HIGH is addressed: the plan is now implemented
(42 files). One test file the executor did not update leaves the gate red.

1. **HIGH: `packages/cli/test/logs-watch.test.ts` has 4 failures, with the same result alone or
   in the whole `packages/cli` run (5177 pass, 4 fail).**
   - `:257` waits for `"watching"`, but the text now says `Watching …`, so the test times out
     after 15 s. This is the same rename the executor fixed in `logs-follow-detached.test.ts`.
   - `:329` expects 1 from `--connect` with no uid. OD4 makes that 2, so the test is stale.
   - `:437` and `:485` pin the comment "the FULL id, never the prefix". `logs --connect <prefix>`
     now prints only `Reading 025e6a9d …`, so the user no longer sees which session the prefix
     resolved to. Either restore the full id in that line (`logs-cmd.ts`) or update these tests
     with a reason that cites `docs/feat/session-short-id.md`.

**Gate:** typecheck clean; lint clean (3490 files). The other tests that import cli code from
tui, daemon and mobile (devices, notice, ws-device-route, pairing e2e) pass 65/65.

**Mutations** (each reverted; `git status` was clean afterwards):
- The JSON `exit` of `config.unknown_key` set to 1 while the command still returns 2 →
  `--json config get nosuch.key` fails. The plan's lie-to-scripts failure mode is pinned.
- `untrustedText` dropped from `rm.not_found` → nothing fails. That is acceptable: `say.ts`
  D5 strips controls behind it.
- `say.ts` `field()` stripping disabled → 4 tests in `say.test.ts` fail (D5 is pinned).

**Latest commit** (`pair-cli.ts` wraps `say`; config, logs-follow and model-free expectations
updated to the new words and exits): correct, and it caused no regressions.

**Executor:** a broad, faithful implementation that records its drift honestly. It ran only
"the 21 touched files", so it missed `logs-watch.test.ts`.

### Round 3

*— claude-opus-5-5, 2026-12-09 (fresh context; a different model from the executor)*

**Verdict: APPROVE.** The Round 2 HIGH is fixed. `logs-watch.test.ts` passes 18/18, and the
whole `packages/cli` suite passes 5167, with 14 opt-in skips and 0 failures. Typecheck is clean.
Lint is clean (3490 files).

- **`Watching` rename and the OD4 exit 2:** the test now matches the new text and exit. Mutation:
  `--connect` with no uid made to return 1 at `logs-cmd.ts:1121` → the test fails. Reverted.
- **Full id versus prefix:** the executor kept the short id on screen
  (`docs/feat/session-short-id.md`). It moved the "the full id is used" check to what reaches the
  daemon instead: `logged` equals `[UID]`. Mutation: removing the prefix expansion
  (`uid = target.id`, `:818`) makes both prefix tests fail. Reverted.
- `git status` was clean after the mutations. The diff only touches tests and the doc, so no
  source changed in this round.

**Executor:** fixed the finding narrowly and turned the full-id check into a stronger one.
