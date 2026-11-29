# feat/serve-to-daemon — `tentacle serve` becomes `tentacle daemon`

> **Status:** implementation (APPROVED — orchestrator decisions below; no AGENTS §7 trust rule is weakened)
> **Branch:** `feat/serve-to-daemon`
> **Type:** feat · **Size:** M (many files, mechanical) · **Blast:** load-bearing (CLI surface + the pod daemon argv + the persisted store the owner's live `serve` uses) · **Suited:** Sonnet executes · fresh-context Opus review (mandatory)
> **Changelog:** `changelog.d/serve-to-daemon.changed.md`

## Context

*— claude-opus-5-5, 2026-11-29*

Slice (1) of `docs/feat/remote-access.md` «Execution order» (owner decision
2026-11-29, `remote-access.md:597`): the user-facing command `tentacle serve`
is renamed `tentacle daemon`. Clean break, no alias (pre-public). Everything
user-facing follows: CLI dispatch and help, `explain`/key docs, built-in skills,
README/ARCHITECTURE/SECURITY/user docs, the mobile app's texts and pairing
hints, the e2e harness that spawns the command. It comes first so every later
remote-access slice uses the new name.

Constraints from the TODO item:
- The owner's daily driver is a running `serve` in `~/assistant` (22+ live
  sessions in `<configDir>/daemon/<projectKey>/`). The running process keeps
  running; the next installed binary must load that store unchanged
  (AGENTS §7 on-disk records: refuse unknown, never half-load).
- The TODO item names a sidecar `host: "serve"` value. **It does not exist
  yet** (see Load-bearing assumption): it is the U0a field planned in
  `remote-access.md:514`/`:579`. So no file on disk carries it.
- Wire strings carrying «serve»: a `protocol.d/` note only if truly breaking.

**Repro** (2026-11-29, this branch = `main` @ 66882ca1; script in
`.tentacle/tmp/serve-to-daemon/repro.ts`):

```ts
import { cliMode } from "../../worktrees/serve-to-daemon/packages/cli/src/flags.ts";
import { POD_DAEMON_MODES, residentStatusCommand } from "../../worktrees/serve-to-daemon/packages/cli/src/pod-resident.ts";
import { podDaemonCommand } from "../../worktrees/serve-to-daemon/packages/cli/src/engine-runtime.ts";
console.log("cliMode(daemon --port 4001) =", cliMode(["daemon", "--port", "4001"]));
console.log("cliMode(serve --port 4001)  =", cliMode(["serve", "--port", "4001"]));
console.log("POD_DAEMON_MODES =", POD_DAEMON_MODES.join(","));
console.log("pod argv =", podDaemonCommand("tentacle").join(" "), "|", residentStatusCommand("tentacle").join(" "));
```
```
cliMode(daemon --port 4001) = prompt
cliMode(serve --port 4001)  = serve
POD_DAEMON_MODES = stdio,bridge,resident,resident-status,resident-stop
pod argv = tentacle serve --bridge --model-proxy | tentacle serve --resident-status
```

Today `tentacle daemon …` is a one-shot PROMPT («daemon …» sent to the model).
That same fact is why the pod-internal word must stay `serve` (Design D2): a
pod's OLD binary given `daemon --resident-status` would not run the probe.

## Implementation

*— claude-opus-5-5, 2026-11-29*

### Load-bearing assumption

**Nothing read back from disk, and nothing a peer matches on over the wire,
carries the word `serve` as a value.** So the rename is CLI dispatch + display
text only, and the owner's existing store loads with zero format change.

Proof:
- Store directory is already `daemon`: `join(config.configDir, "daemon",
  projectKey(config.cwd))` (`packages/cli/src/serve.ts:224`); the same root is
  read by `devices-cmd.ts:273` and `logs-cmd.ts:252`.
- Sidecar format constant is `"tentacle-daemon-state"`
  (`packages/daemon/src/daemon-state-file.ts:54`). The written field set is
  `format, schemaVersion, id, logHead, k, tail, lastActiveAt, updatedAt, title,
  turns, enqueueIds, returned` + optional `turn, archivedAt, head, autoAccept,
  pinnedAt, schedules, apps` (`sidecarOf`, `daemon-state-file.ts:158-194`) — no
  `host`, no `kind`, no command name. The reader checks only `format` and
  `schemaVersion ∈ DAEMON_STATE_VERSIONS` before the fields
  (`daemon-state-file.ts:336-344`, set at `:94-100`).
- The `host: "serve" | "laptop"` sidecar field is a PLAN, not code:
  `docs/feat/remote-access.md:514` (introduced with a `DAEMON_STATE_VERSION`
  bump by slice U0a, `:579`). No reader or writer of it exists
  (`rg 'host' daemon-state-file.ts` → no match). This slice fixes its value
  as `"daemon"` before it is ever written, so no old-value file can exist and no
  migration/compat reader is needed.
- Sibling daemon records store a field NAMED `serveId`
  (`packages/daemon/src/device-store.ts:1376`, validated `:1405-1407`); it is a
  key name, and its value is the path segment phones already dial
  (`ws(s)://host:port/s/<serveId>/e2e`, `device-store.ts:1372`). Kept as is.
- Wire: `VersionMismatchDataSchema` is `{client, daemon:{protocol, tentacle?},
  update}` — no kind (`packages/protocol/src/session.ts:374-378`). The
  daemon's `DaemonIdentity.kind` (`packages/daemon/src/version-mismatch.ts:13`,
  set `serve.ts:900`) and the client's `DaemonKind`/`daemonKind`
  (`packages/client/src/version-mismatch.ts:13`, `remote-client.ts:1209`,
  `local-runtime.ts:1197`) are process-local: never serialized. The mismatch
  MESSAGE is free text shown verbatim (`client/version-mismatch.ts:30-32`).
  Workflow refusal texts ("…laptop or serve session",
  `daemon/src/hosted-session.ts:872` etc.) are display only: the app has its own
  constant (`apps/mobile/src/workflow-start.ts:102`) and compares no reason text
  (`rg 'reason ===' apps/mobile/src` → only enum reasons). The 404 body
  `"no such serve here"` (`daemon/src/ws-server.ts:390`) is read by no client
  (`rg 'no such serve'` → that line only).
  ⇒ **No `protocol.d/` note**: nothing breaks on the wire.

### Preconditions

- P1 — the pod daemon argv is built laptop-side and run by the POD's binary,
  which may be OLDER: `podDaemonCommand` → `[bin, "serve", "--bridge",
  "--model-proxy"]` (`cli/src/engine-runtime.ts:103-106`); `residentCommand`
  (`cli/src/pod-resident.ts:97-108`); `residentStatusCommand` /
  `residentStopCommand` — «The one-shot commands `attach` runs with the pod's
  OLD binary» (`pod-resident.ts:836-842`). Every pod invocation carries one of
  `POD_DAEMON_MODES` (`pod-resident.ts:756`) as a separate token.
- P2 — hidden subcommands are dispatched on `args[0]` before `--help` and
  before `cliMode`/`parseArgs` (`cli/src/main.ts:749-783`, mode at `:799`); a
  check placed there runs before any config load (`loadConfig` at
  `main.ts:1042`), so no scaffold and no `apiKeyCommand`.
- P3 — `args` there is `session.rest` (`main.ts:747`), i.e. after
  `--model`/`--profile` extraction, so `tentacle --model X serve` is seen as
  `serve` too. `SESSION_COMMANDS` decides which words take those flags after
  them (`cli/src/flags.ts:751`).
  **Corrected in Execution:** that last clause is wrong. A leading
  `--model`/`--profile` before a subcommand makes `extractSessionFlags` return
  `ok: false` (exit 1) before `main` sees `rest`. So this case does not get
  the hint: the existing «goes after the command» refusal names `tentacle
  daemon` instead.
- P4 — `serve`'s single argument spec is `ARGS.serve`
  (`flags.ts:119-…`), its usage `USAGE.serve` (`:960-961`), its mode member
  (`:848`), `USES_MODEL.serve` (`:902`), `cliMode` (`:930`), `SUBCOMMANDS`
  (`:734`); `main.ts` branches on `mode === "serve"` at `:1033`, `:1045`,
  `:1062`, `:1266`. The built-in skills generator reads `ARGS.serve` and
  `USAGE` (`scripts/builtin-skills-gen.ts:63-79`).
- P5 — the e2e harness spawns the host daemon by argv:
  `[execPath, main.ts, "serve", "--port", …]` (`apps/mobile/e2e/run.ts:643-648`);
  no Maestro flow asserts a text containing `serve`
  (`rg serve flows/*.yaml | rg 'visible|text:'` → none).
- P6 — test seam for the host daemon in `main`: `io.startDaemon`
  (`main.ts:627`, used `:1328`).

### Design

**D1 — CLI: `daemon` is the command; `serve` alone is refused with a hint.**
- `flags.ts`: rename the mode/spec/usage key `serve` → `daemon` (`CliMode`,
  `ARGS.daemon`, `USAGE.daemon`, `USES_MODEL.daemon`). `cliMode`: `first ===
  "daemon" || first === "serve"` → `"daemon"`. `SUBCOMMANDS` and
  `SESSION_COMMANDS` contain both words (`serve` stays parseable for D2).
  `main.ts` `mode === "serve"` → `"daemon"` (4 sites).
- New pure predicate next to `POD_DAEMON_MODES` (`pod-resident.ts`):
  `renamedServe(args: readonly string[]): string | undefined` — returns the
  hint when `args[0] === POD_DAEMON_SUBCOMMAND` and no token of `args` is
  `--<mode>` for a `POD_DAEMON_MODES` mode; else `undefined`. `main.ts` calls
  it right after the hidden subcommands (`:777`, before `--help`): prints the
  hint to stderr, returns **2**. Hint (one line, never echoes the user's args —
  they may carry `--token`):
  `` [error] `tentacle serve` is now `tentacle daemon` (same flags) ``
- `tentacle daemon` accepts the same flags as `serve` did, pod modes included
  (one spec, one handler); the pod modes stay undocumented as today.

**D2 — the pod-internal word stays `serve`, behind ONE constant.**
`export const POD_DAEMON_SUBCOMMAND = "serve"` in `pod-resident.ts`, used by
`podDaemonCommand`, `residentCommand`, `residentStatusCommand`,
`residentStopCommand` and `renamedServe` (the `DELETE_POD_SUBCOMMAND`
pattern). Reason: P1 — an older pod binary must keep understanding the argv
of a newer laptop, and a newer pod binary that of an older laptop (both carry a
pod-mode flag, so D1 accepts them). Flipping it later is a one-line change once
no pre-rename pod binaries are in the field.

**D3 — on disk: nothing changes.** Store dir (`daemon/`), sidecar format and
versions, log header, sibling records and `serveId` stay byte-identical. No
`DAEMON_STATE_VERSION` change. The future U0a `host` value is `"daemon"`: the
executor replaces `host: "serve"` with `host: "daemon"` (and «a `serve`
session» wording where it names that value) in `docs/feat/remote-access.md`
`:509-555`, so U0a is planned against the right value.

**D4 — user-facing text.** Every string a user or agent reads that names the
command or the host process says `tentacle daemon` / `daemon` (list in Files).
A verb «serve» (`logs does not serve ${method}`, `ws-channel.ts:229`,
`image-input.ts:213`, `remote-client.ts:5012`) is not the command: untouched.

**D5 — what is deliberately NOT renamed** (internal, keeps the diff legible):
file names `packages/cli/src/serve*.ts` and every `serve-*.test.ts`;
`startDaemon`/`startStdioDaemon`/`SessionHost`; `DaemonIdentity.kind "serve"`
and client `DaemonKind "serve"` (process-local, P/assumption); `serveId`
(on-disk key + the phone's dial path); mobile identifiers such as
`skew.serve`; the generated-block id `a2a-serve-flags` (an HTML comment in a
SKILL.md); e2e hook file names (`05-start-serve.js` …); code comments;
historical task docs under `docs/feat|fix|eval/` (records); `CHANGELOG.md`
(never edited, AGENTS §10); `TODO.md` (orchestrator's).

#### Orchestrator decisions (owner delegated; recommended option taken)

1. **Old name: refuse with a one-line hint, exit 2** (not silently ignored, not
   an alias). Alternative rejected: no hint — `tentacle serve` would become a
   strict-args error at best, and the owner's restart scripts would fail
   cryptically.
2. **Pod-internal `serve --stdio/--bridge/--resident*`: keep the word**, one
   constant (D2). Evidence P1: renaming breaks `attach` on a pod running an
   older binary. Owner said rename optional.
3. **Sidecar `host`**: no on-disk value to migrate; U0a writes `"daemon"` from
   birth (D3). Alternative rejected: a reader accepting both values — compat
   code for a value that was never written.
4. **No protocol.d note** (assumption, wire bullet).
5. **AGENTS.md / `docs/AGENTS-core.md`**: add ONE terminology line at the top
   of AGENTS §7 (and the digest's §7): «`serve` below = the host daemon, the
   command `tentacle daemon`; pod daemons keep the internal `serve --stdio`
   word». No rewrite of §7 here (U0b rewrites the persistence bullet anyway,
   `remote-access.md:580`).
6. **Website** (`.tentacle/site/`, gitignored, not in the repo): listed for the
   owner, not edited — `www/index.html` (4 hits), `www-next/index.html` (2),
   `www/privacy/extension/index.html` (1); the `*.bak-*` copies are ignored.

No choice here weakens an AGENTS §7 trust rule (the pod still gets only the
argv it got before; nothing laptop-side gains a capability).

### Files

Dependency order. Line numbers are `main` @ 66882ca1.

- **protocol** — none.
- **daemon** — `src/version-mismatch.ts:60,63` (advice → `"tentacle daemon"`);
  `src/session-persister.ts:695` («another tentacle daemon (pid …)»);
  `src/ws-server.ts:390` («no such daemon here»); `src/hosted-session.ts:872,
  3090,3162,3217,3316,3351,4816,5027` («laptop or daemon session»);
  `src/mcp/tools.ts:160,222,251,591` + `src/mcp/http.ts:51` («this daemon»).
- **agent / tools** — `agent/src/workflow-driver.ts:461,858`;
  `tools/src/schedule.ts:161` (same workflow wording).
- **config** — `src/key-docs.ts` (the 17 user strings naming `serve`);
  `src/config-value.ts:373`; `builtin-skills/tentacle/SKILL.md`,
  `builtin-skills/tentacle-a2a/SKILL.md` (prose) then regenerate their blocks
  via `scripts/builtin-skills-gen.ts` (`:76` `ARGS.serve` → `ARGS.daemon`).
- **client** — `src/version-mismatch.ts:17` (`OLD_DAEMON_ADVICE`).
- **cli** — `src/pod-resident.ts` (`POD_DAEMON_SUBCOMMAND`, `renamedServe`,
  `:103`, `:838`, `:841`); `src/engine-runtime.ts:105`; `src/flags.ts`
  (`:119` spec key, `:734`, `:751`, `:761` connect refusal text, `:848`,
  `:902`, `:930`, `:960-961`); `src/main.ts` (hint at `:777`; help text
  `:383-473` and `:425-436`; modes `:1033,1045,1062,1266`; `[serve error]` →
  `[daemon error]` `:1316,1375`); `src/serve.ts:603,756,1158` (messages; `:900`
  kept); `src/pair.ts:260`; `src/pair-addresses.ts:239`;
  `src/devices-cmd.ts:497`; `src/connect-device.ts:174,438`;
  `src/logs-cmd.ts:649,958,959`; `src/wiring.ts:1166`.
- **mobile** — `src/pairing-flow.ts:168`; `src/link-diagnosis.ts:131-132,210,217`;
  `src/project-rows.ts:229-230,469`; `src/workflow-start.ts:102`.
- **e2e / scripts** — `apps/mobile/e2e/run.ts:648` (`"serve"` → `"daemon"`:
  bare `serve` now exits 2, P5); `apps/mobile/e2e/README.md` (commands).
- **docs** — `README.md`, `ARCHITECTURE.md`, `SECURITY.md`, `docs/BUILD.md`,
  `docs/extensions.md`, `docs/container-config-sources.md`,
  `docs/attach-detach-behaviour.md`: the user command only; `AGENTS.md` +
  `docs/AGENTS-core.md` one line (decision 5); `docs/feat/remote-access.md`
  host value (D3).
- **changelog** — `changelog.d/serve-to-daemon.changed.md`:
  `- **`tentacle serve` is now `tentacle daemon`.** Same flags; `tentacle serve` now stops with a one-line hint. A daemon already running keeps running — restart it (and any script or service that starts it) with `tentacle daemon` after installing this version. Its sessions, paired phones and settings are kept as they are.`
- **tests** — listed below; existing assertions on the old strings are updated
  in the same commits as their source.

### Failure modes

| Case | What happens | Converges |
|---|---|---|
| User / script runs `tentacle serve [flags]` on the new binary (owner's `~/assistant` restart) | hint on stderr, exit 2, before config/scaffold/key commands (P2); token not echoed | user reruns as `tentacle daemon`; changelog says so |
| `tentacle --model X serve` | `session.rest[0] === "serve"` (P3) → same hint | as above |
| `tentacle serve --help` | hint (check precedes `--help`) | as above |
| New laptop, OLD pod binary (`run`/`attach`/resident probes) | argv still `serve --bridge/--resident*` (D2) | unchanged behaviour |
| OLD laptop, NEW pod binary | argv `serve` + pod flag → accepted (D1 predicate) | unchanged behaviour |
| Owner's running `serve` (old build) holds the store lock; new `tentacle daemon` starts in the same project | refused by the persister lock, message now «another tentacle daemon (pid N) owns …» | stop the old one, start the new one; store untouched |
| New `tentacle daemon` loads the store an old `serve` wrote | same dir, same format/versions (assumption) → loads; archived sessions stay archived | nothing to converge |
| Old daemon (pre-rename) answers a new client with a `VersionMismatch` | its own message says «restart "tentacle serve"» (daemon-worded) | the user runs it with the new binary → hint → `tentacle daemon` |
| Older mobile build shows «run `tentacle serve`» | user gets the CLI hint | converges in one step |
| Paired phones | `serveId`, sibling records, relay secret untouched | keep working, no re-pair |
| A downgrade (new → old binary) | no file was changed by the new one | old binary loads as before |

No silent drop: every refusal is a printed line with an exit code.

### Tests

Red before green: write/adjust each test first, run it on unmodified source,
paste the red line in Execution.

1. **`cli/test/main.test.ts`** — `main([…, "daemon", "--port", "0", …], { io:
   { startDaemon: spy } })` reaches the injected `startDaemon` with the parsed
   host/port. RED today: `daemon` is a prompt (repro).
2. **`cli/test/main.test.ts`** — `["serve"]`, `["serve", "--port", "1",
   "--token", "s3cret"]`, `["serve", "--help"]`, `["--model", "x", "serve"]`:
   exit 2, stderr exactly the hint, stderr does NOT contain `s3cret`, the
   `startDaemon` spy never called, the temp configDir not created (no
   scaffold). RED today: it starts the daemon.
3. **`cli/test/pod-resident.test.ts`** (or the file that tests the builders) —
   table test of `renamedServe`: each `POD_DAEMON_MODES` flag → `undefined`;
   no flag / `daemon …` / empty → hint only for `serve`. Pin
   `POD_DAEMON_SUBCOMMAND === "serve"` and that `podDaemonCommand`,
   `residentCommand`, `residentStatusCommand`, `residentStopCommand` emit it at
   argv[1], with a comment naming P1. Existing `main.test.ts:213,237,277` and
   `serve-resident.test.ts:488,834,840` (pod modes via `serve`) stay green
   unchanged — they ARE the skew guard. Mutation: set the constant to
   `"daemon"` → the pin and the `:277` probe test must fail.
4. **Old-store golden test** (`cli/test/serve-persistence.test.ts`): a
   sidecar + log written by TODAY's writer (generate once with a repro in
   `.tentacle/tmp/serve-to-daemon/`, paste the bytes into the test as string
   literals — one archived, one live session, schemaVersion 1) placed in
   `<configDir>/daemon/<projectKey(cwd)>/`; `startDaemon(config, {host:
   "127.0.0.1", port: 0})` lists both with their titles and the archived one
   stays archived, and the two files are byte-identical after start (drop this
   last assertion only if the repro shows a start legitimately rewrites them —
   record it as drift). This cannot be red on the code (the format does not
   change — that is the point); non-vacuity BY MUTATION, both must turn it red:
   (a) `serve.ts:224` `"daemon"` → `"serve"`; (b) `DAEMON_STATE_FORMAT` →
   `"tentacle-serve-state"`. Paste both red lines.
5. **Strings** — update first (red), then source (green):
   `daemon/test/version-mismatch.test.ts`, `daemon/test/integration.test.ts:313`,
   `client/test/version-mismatch.test.ts:61`, `cli/test/connect.test.ts:713,754`,
   `cli/test/serve-limits.test.ts:162`, flag/usage tests that pass `serve` in
   host mode (`model-flag.test.ts:90`, `output-streams.test.ts:214,272`,
   `profile-flag.test.ts:101,118,177`, `session-flags.test.ts:109,179`,
   `serve-signal-record.test.ts:46`, `config-run.test.ts:172`,
   `config/test/config-value.test.ts:401`), mobile unit tests asserting the
   texts of `pairing-flow`/`link-diagnosis`/`project-rows`/`workflow-start`,
   and the builtin-skills freshness test after regeneration.
6. **Gate** — `bun run check` (lint baseline clean). The mobile e2e gate is
   the orchestrator's before merge: `run.ts:648` changed, so at least one
   pairing flow + flow 05 (stop/start the daemon) must run.

Unverified here: whether the e2e harness or any script outside the repo
(owner's `~/assistant` launcher, launchd) starts `serve` — the executor
reports any hit outside the repo instead of editing it.

## Execution

*— claude-sonnet-5-5, 2026-11-29*

**Load-bearing check: holds.** A grep for the literal `"serve"` outside tests
finds only these: the process-local `DaemonKind`/`DaemonIdentity.kind`, the pod
argv, the CLI `mode` sites and `e2e/run.ts:648`. The store dir and
`DAEMON_STATE_FORMAT` read as the plan says, and `VersionMismatchDataSchema` has
no kind. The repro (`.tentacle/tmp/serve-to-daemon/repro.ts`) matched the
Context output exactly.

**As built, in order.** CLI D1/D2, then user strings (tests first), then the
golden test, `key-docs` and skills (regenerated), docs, the e2e harness and the
changelog fragment. No schema changed, so there is no `protocol.json` change and
no `protocol.d/` note.

**Red before green.**
- Test 1 (`daemon`): `Expected [{host,port}] / Received []`.
- Test 2 (`serve`): `"code": 2` expected, `1` received, stderr `[serve error] spy: not starting` (it started the daemon).
- Strings: 25 fails on the old texts before the source change (`339 pass, 25 fail`). Further old-text assertions turned red after it and were updated: `pair`, `pair-addresses`, `connect-pair`, `connect-device-main`, `model-free-commands`, and mobile `project-rows`.
- `pod-resident.test.ts` is new; it tests new symbols, so its evidence is the mutations below.

**Mutations (each applied, shown red, reverted).**
| Mutation | Red |
|---|---|
| `daemonStoreDir` `"daemon"` → `"serve"` | golden test: listed `[]` (`Expected -12 / Received +1`) |
| `DAEMON_STATE_FORMAT` → `"tentacle-serve-state"` | golden test: listed `[]` |
| `POD_DAEMON_SUBCOMMAND` → `"daemon"` | `Expected "serve" / Received "daemon"` (pin); the `renamedServe` table also fails |
| drop the pod-mode exemption in `renamedServe` | the table, `serve refuses the removed flags`, and the status probe test (`main.test.ts:277`) |

**Drift.**
1. **P3 was wrong.** `tentacle --model X serve` fails in `extractSessionFlags`
   (exit 1) before `renamedServe` runs. Instead of the hint (exit 2), the
   existing refusal now names `tentacle daemon --model X`. Nothing is loaded or
   started. The alternative was pod-mode knowledge in the pure `flags.ts`.
2. **Test 3's mutation claim.** `POD_DAEMON_SUBCOMMAND = "daemon"` does not
   turn `main.test.ts:277` red, because it types a literal `serve` that then
   stops being refused. The pin catches it. The exemption mutation above is what
   exercises `:277`.
3. **Test 4's byte check** is narrowed, as the plan allowed. A load rewrites the
   live log's segment (a `reload` base). The test checks that the archived
   session's two files are byte-identical, and that the live log keeps its
   header and messages. The fixture bytes came from the current writer
   (`.tentacle/tmp/serve-to-daemon/golden.test.ts`); this branch changes no
   format code.
4. **Files beyond the list.** `docs/guide/*.md` (user docs). The app's
   skew note, «serve N» → «daemon N», plus «its daemon predates…»
   (`link-diagnosis.ts`, user-visible; the field name `skew.serve` is kept).
   `session-flags.test.ts` also pins the new refusal text.

**Evidence.**
- Covering tests, run with `--parallel` over the CLI `main`/`serve-*`/`connect*`/flags/`engine-runtime` files, config, the touched daemon/client/agent/tools files and the mobile text files: `1754 pass, 1 skip (opt-in), 0 fail` (105 files). An earlier run also covered CLI `pair*`, `logs*`, `devices*` and `model-free`; its only 5 fails were old texts, fixed and rerun green.
- `bunx tsc -p apps/mobile --noEmit`: clean. `bunx biome check` on the changed TS/JSON files found 2 format issues, fixed with `--write`.
- E2E, `scripts/e2e-gate.sh 0B43D716-… --only 05-daemon-down` (harness spawns `daemon`; pairing, stop, restart): `05-daemon-down PASS 90 s` / `GATE PASS — 1 passed, 0 failed, 0 known-bug, 0 quarantined (of 1; 90 s)` (run 1795981396847). No e2e run on the base commit: there the old harness and the old CLI agree. The red half of the argv change is test 2.
- Not run here (the orchestrator's gate): full suite, whole-repo typecheck and lint.
- Local setup: `bun install --frozen-lockfile` in this worktree, for the mobile tests.

**Outside the repo, not edited.** I did not search outside the repo, so whether
the owner's `~/assistant` launcher or a launchd job starts `serve` is
unverified: check those before restarting. The website hits in decision 6 are
also still the owner's.

### Fix round 1

*— claude-sonnet-5-5, 2026-11-29*

**Finding 1 (MEDIUM, D4 docs): FIXED.** The host command is renamed in
`docs/ops/relay-deploy.md`, `docs/ops/apps-host-deploy.md` and
`docs/architecture/F3-remote-control.md`. The same defect was also in
`docs/architecture/skills.md`, `CONTRIBUTING.md` and two host mentions in
`docs/architecture/F4-pod-execution.md`, now renamed too. Kept on purpose:
pod-internal `serve --stdio` (D2), `Bun.serve`, `tailscale serve`, the verb,
and the dated ops-log entry (`apps-host-deploy.md`, 2026-11-27, a record). No
code changed, so no new test; the guard is a grep.

```
G='tentacle serve\b(?! --stdio)'; P='docs/ops docs/architecture CONTRIBUTING.md'
RED:   git grep -nP "$G" HEAD -- $P
HEAD:docs/architecture/F3-remote-control.md:53:1. Start a daemon: `tentacle serve [--host H] [--port P]`.
HEAD:docs/architecture/F3-remote-control.md:380:tentacle serve [--host 127.0.0.1] [--port 4000] [--token T|--token-command CMD]
HEAD:docs/ops/relay-deploy.md:212:tentacle serve --relay wss://relay.tentacle.so
HEAD:docs/ops/relay-deploy.md:352:`tentacle serve --relay wss://relay.tentacle.so` then ask the phone's Settings
GREEN: git grep -nP "$G" -- $P        → no output, exit 1
MUTATION (F3:53 put back to the old command, then reverted):
docs/architecture/F3-remote-control.md:53:1. Start a daemon: `tentacle serve [--host H] [--port P]`.   (exit 0)
```

The guard only matches the `tentacle serve` form. The bare `` `serve` ``
mentions were checked by reading `git grep -nw serve` over the same paths.

The tests that read the two runbooks (`apps/relay/test/deploy.test.ts`,
`apps/apps-host/test/deploy.test.ts`) give `49 pass, 0 fail`. Mobile e2e was
not re-run (docs only): Review's `05-daemon-down` result is still inconclusive
and still to be re-run by the orchestrator before merge.

## Review

*— claude-opus-5-5, 2026-11-29* (fresh context; same model as the plan's author, a different one from the executor)

**Verdict: REQUEST-CHANGES** (one MEDIUM, docs only; code is sound).

**Findings**
1. MEDIUM — D4 is incomplete: runbooks still tell users to run the command that now exits 2.
   `docs/ops/relay-deploy.md:212,352` (`tentacle serve --relay wss://…`), `:406` (`serve --push-grace`),
   `:505`; `docs/ops/apps-host-deploy.md:358,367,376,396`; `docs/architecture/F3-remote-control.md:53,380`.
   Scenario: an operator following the relay deploy runbook copies `tentacle serve --relay …` and hits the
   refusal hint. It converges in one step, but this is the outcome D4 says must not happen. The plan's Files
   list left out `docs/ops/` and `docs/architecture/`. Fix: rename the user command there; leave pod-internal
   `serve --stdio/--bridge` alone.

**Gate:** typecheck clean; lint clean (2882 files); touched files: 220 pass / 0 fail across 7 files. Full
`bun run test`: 22231 tests, 4 fail + 1 error, all in `docker/test/ssh-dialer.test.ts` (the diff does not
touch it; it passes alone: 24/0). That is a parallel-load flake from before this branch, not this branch's.
**Mobile e2e** `--only 05-daemon-down`: GATE FAIL twice, both `maestro.DeviceUnreachableException … during
viewHierarchy` (the simulator driver). The harness's `daemon` argv itself worked: daemon listening, seeded,
pairing line printed (runs 1795983453574, 1795983504844). So the e2e result is **inconclusive (infra)**:
not red, not green. Stopped there under the two-strike rule. The orchestrator re-runs it before merge.

**Mutations (each reverted, `git status` clean):** `POD_DAEMON_SUBCOMMAND`→`"daemon"` → 4 fail (pin plus
main D1 tests). Note: the old `main.test.ts` pod-mode tests stayed green, unlike the plan's claim, because
they pass literal `serve`. The pin is the guard. Dropping the `renamedServe` call in `main` → the hint test
fails. `daemonStoreDir` `"daemon"`→`"serve"` → the golden old-store test fails.

**Attacks tried:** (a) old laptop → new pod binary: `serve --bridge/--stdio/--resident*` passes
`renamedServe`, `cliMode`→`daemon`, same `ARGS` spec. Holds. (b) Token echo: hint is a constant. Holds.
(c) Refusal before scaffold/`apiKeyCommand` (`main.ts:778`, before `loadConfig`): test asserts no configDir
created. Holds. (d) Remaining argv builders that emit the old word: `rg '"serve"' packages/*/src`. Only the
constant, `SUBCOMMANDS`/`cliMode`, and process-local `kind` are left. Holds. (e) Wire/disk values: no
`protocol.d` needed, store dir and format unchanged (golden test). Holds. (f) User docs: finding 1.

**Executor:** minimal, faithful to D1–D5. It recorded the P3 correction honestly as drift.

### Round 2

*— claude-opus-5-5, 2026-11-29*

**Verdict: PASS.** Commit b4542f30 touches Markdown only (`docs/ops/relay-deploy.md`, `docs/ops/apps-host-deploy.md`,
`docs/architecture/F3-remote-control.md`, `F4-pod-execution.md`, `skills.md`, `CONTRIBUTING.md`).
- Finding 1 fixed: every user command I listed now reads `tentacle daemon`. A re-grep leaves only
  `tailscale serve` (F3:95, a different tool) and a dated deploy-log entry (apps-host-deploy:417, a record).
  Pod-internal `serve --stdio/--bridge` wording is left alone, as D2 requires.
- Mutation: not applicable (no code or test changed); the Round 1 mutations still stand.
- Regressions: none possible from prose. typecheck clean; lint clean (2882 files).
- Still open from Round 1: the mobile e2e result for `05-daemon-down` was inconclusive (the simulator
  driver failed, `DeviceUnreachableException`). The orchestrator re-runs it before merge.
