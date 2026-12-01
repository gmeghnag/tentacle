# feat/ps-how-to-reach — `tentacle ps` says what each live thing is and how to open it

> **Status:** implementation (APPROVED)
> **Branch:** `feat/ps-how-to-reach`
> **Size:** M · **Blast:** cross-module · **Suited:** Opus plan, Sonnet/DeepSeek exec; standard in-context Review (no §7 invariant touched: display + an error message only)
> **Changelog:** `changelog.d/ps-how-to-reach.changed.md`

> **OWNER AMENDMENT 2 (01/12 19:10 — OVERRIDES amendment 1's «keep today's sections»):** ONE table, every live thing is a row, `daemon` and `tui` are ENGINES next to docker/podman/kubernetes (like `docker ps`). Approved shape (owner's real case):
> ```
> NAME                ENGINE   WHERE         STATE         SESSIONS
> 6d821d              tui      ~/trash       idle 7h       1 · ttys000
> assistant           daemon   ~/assistant   relay on      hidden (token)
> trash               daemon   ~/trash       relay on      1 · phone
> ssa                 docker   ~/api         idle          1
> tentacle-c219402f   podman   ~/tentacle    unreachable   —
> open: tentacle connect assistant · tentacle connect trash · tentacle attach ssa
> podman local: not reachable — run podman machine start
> ```
> - NAME: daemon → its paired name (else the folder's base name); workload → its name; TUI → its session id.
> - WHERE: tui/daemon → the folder; **docker/podman → the MOUNT** (owner: «il where di podman/docker deve mostrare il mount»); kubernetes → the mount/workdir if known, else namespace.
> - SESSIONS: how many it serves + who is attached (a terminal tty, phone, connect).
> - Live things only; rows grouped by engine. ONE dim `open:` line with the real commands, then engine notices (unreachable engine) as today.
> - PID, port, relay detail, age, mount host path etc. → `tentacle ps -o wide` (kubectl-like), not the default view.
> - Everything else in amendment 1 (plain words, `hidden (token)`, connect errors) still holds.

> **OWNER AMENDMENT (01/12 19:00, after seeing mockups v1 and v2 — OVERRIDES the variant-A layout in this plan):** «quasi mi piace di più la vista di oggi, le altre sono affollate». So:
> - **Keep TODAY's compact tables** (today's sections and columns, today's widths). NO «HOW TO OPEN IT» column, no WHAT column, no nesting.
> - **Live things only** (the earlier decision stands): no row for a conversation that only exists on disk; open TUIs, daemons with what they serve, running pod sessions, workloads.
> - **How to reach = ONE dim hint line under a section, with the REAL commands of its rows** (never `<NAME>`/`<ID>` placeholders), only when the section has rows, e.g. `open: tentacle attach ssa` / `connect: tentacle connect assistant` / `in its terminal (ttys000) · /remote-control to reach it elsewhere`.
> - **Plain words where today's are cryptic:** `(terminal session)` → something like `TUI · ttys000`; `?` + `needs a token` → `sessions hidden (token)` (the daemon is fine: it was started with a token and `ps` does not have it).
> - `connect <ps-id|folder>` errors naming the right command: unchanged (keep).

## Context

*— claude-opus-5-5, 2026-12-01*

Owner, 01/12: «non si capisce molto cosa sono e come ci si collega». Today's
`tentacle ps` (docs/feat/tentacle-ps.md, tentacle-ps-sections.md) has three
faults, all visible in the repro below:

1. **What a row is** is unclear: `6d821d (terminal session) local ~/trash` is a
   TUI still open in another window, not a daemon or a saved chat.
2. **How to open it** is never said: `tentacle connect dcc0ce` and
   `tentacle connect ~/assistant` both fail with `no paired computer named …`
   (`unknownName`, `packages/cli/src/connect-device.ts:292-301`), which knows
   only paired names.
3. `?` + `needs a token` says nothing useful.

**Owner decision (01/12 18:45):** mockup **variant A**
(`.tentacle/mockups/ps-how-to-reach/index.html`): a «HOW TO OPEN IT» column with
the exact command per row, a plain-words WHAT column, the daemon's paired NAME,
`hidden ¹` + a footnote instead of `?`/`needs a token` — **with one change**:
«non mi piace che ci siano le sessioni riportate in quanto non sono oggetti
fisici come un daemon in esecuzione o una TUI aperta, solo una conversazione che
è stata scritta recentemente, cosa diversa per una sessione servita o con TUI».
So `ps` lists only LIVE things — open TUIs, running daemons (with the sessions
each SERVES now), workloads (with the session of a live run on them) — and the
top-level SESSIONS section goes. Also: `connect <ps-id|folder>` errors name the
command that works (mockup «connect proposed» frames, kept verbatim in Design
D6); a daemon row's PORT is its real listening port. Phone parity: none (CLI
only). Details delegated to the planner.

**Repro** (2026-12-01, `main` @ c6c15ef2; pure, `.tentacle/tmp/ps-how-to-reach/repro.ts`:
`psRows` + `renderPsOverview` over the mockup's cases — a paired relay-on daemon
on ~/blog with one session waiting, an unpaired daemon on ~/work, a network
daemon on ~/assistant ps cannot read, a local TUI, a detached docker run):

```ts
// Today's `tentacle ps` on the mockup's cases (pure: psRows + renderPsOverview).
import { psRows, renderPsOverview } from "../../worktrees/ps-how-to-reach/packages/cli/src/ps-view.ts";

const home = "/Users/you";
const now = Date.parse("2026-12-01T18:00:00Z");
const h = (n: number) => now - n * 3_600_000;
const blog = {
  pid: 40112, host: "127.0.0.1", port: 4001, tls: false, cwd: `${home}/blog`, startedAt: h(30),
  serveId: "BLOGSERVEID", addresses: ["wss://relay.example/d/BLOGSERVEID/e2e"],
};
const work = { pid: 51230, host: "127.0.0.1", port: 4002, tls: false, cwd: `${home}/work`, startedAt: h(5), serveId: "WORKID" };
const assistant = { pid: 84905, host: "0.0.0.0", port: 4001, tls: false, cwd: `${home}/assistant`, startedAt: h(50) };
const entry = (id: string, title: string, cwd: string, upd: number, extra = {}) => ({
  sessionId: id, title, cwd, createdAt: upd, updatedAt: upd, running: false, attached: 0, archived: false, ...extra,
});
const view = psRows(
  {
    daemons: [
      { kind: "listed", record: blog, entries: [entry("a41f9c00-0000-4000-8000-000000000001", "draft post", blog.cwd, h(1), { asks: 1, attached: 1, clients: { app: 1, terminal: 0, other: 0 } })] },
      { kind: "listed", record: work, entries: [entry("9b07e100-0000-4000-8000-000000000002", "release notes", work.cwd, h(2), { asks: 0 })] },
      { kind: "fault", record: assistant, fault: { kind: "needs_token" } },
    ],
    presence: [
      { pid: 95199, sessionId: "6d821d00-0000-4000-8000-000000000003", cwd: `${home}/trash`, place: { kind: "local" }, turn: "idle", since: h(7) },
    ],
    runs: [{ name: "ssa", engine: "docker", state: "idle", attached: [], sessionId: "dcc0ce00-0000-4000-8000-000000000004" }],
    problems: [],
  } as never,
  now,
  home,
);
console.log(renderPsOverview({ sessions: view.rows, daemons: view.daemons, workloads: [] }).join("\n"));
```

```
$ bun .tentacle/tmp/ps-how-to-reach/repro.ts
SESSIONS
ID       SESSION              WHERE           STATE                 CLIENTS
a41f9c   draft post           daemon ~/blog   waiting for you (1)   phone
9b07e1   release notes        daemon ~/work   idle 2h               —
6d821d   (terminal session)   local ~/trash   idle 7h               1 term (pid 95199)
dcc0ce   (pod) ssa            docker          idle                  —

DAEMONS
FOLDER        PID     PORT   SESSIONS   RELAY   STATE
~/blog        40112   4001   1          on      ok
~/work        51230   4002   1          off     ok
~/assistant   84905   4001   ?          ?       needs a token
```

No row says how to open it; ~/blog's paired name `blog` appears nowhere; the
mockup's real `connect dcc0ce` / `connect ~/assistant` output is
`[error] no paired computer named 'dcc0ce' — paired: assistant, blog`.

## Implementation

*— claude-opus-5-5, 2026-12-01*

**APPROVED** (orchestrator, owner-delegated details; no choice below weakens an
AGENTS §7 trust rule — see Preconditions P6).

### Load-bearing assumption

**Every row `ps` already gathers is backed by a live process or workload, so
"only live things" is a regrouping of the SAME facts, not a new data source.**

- A daemon's listed, non-archived entries are LOADED sessions: `archived` =
  "Ended and kept, not loaded" (`packages/protocol/src/session.ts:2625-2626`),
  and `ps` already drops archived ones (`packages/cli/src/ps-view.ts:203,251`).
  A non-archived entry is one the daemon serves now — whether or not a client
  is attached.
- A presence record is a live TUI: a dead holder (or a reused pid) is swept at
  read (`packages/cli/src/tui-presence.ts:147-152`).
- A run's relay is live iff `KeptRelay.pid` is present (`packages/cli/src/kept.ts:327-328`).
- `ps` never reads the laptop's session logs today (`ps-cmd.ts:244-257` reads
  daemon records, presence, the kept index only) — so no "conversation only on
  disk" row exists to remove; what goes is the SESSIONS *section* that
  presented live sessions as free-standing objects.

### Preconditions

- **P1 — the commands printed work.** `tentacle --resume <id>` on a
  daemon-owned session resolves `hosted` and ATTACHES to the daemon, never
  loads a copy (`packages/cli/src/session-resume.ts:68-72`); without an id the
  picker lists the daemon's sessions too (`session-resume.ts:142-147`). It is
  per-project, hence `cd <folder> && …`. `connect <name> [--resume [id]]`
  (`main.ts:529`, `connect-device.ts:304`; `--resume` wired at `main.ts:1001-1019`).
  `attach <name>` looks the name up in the kept index (`main.ts:371`; AGENTS §7
  pod lifecycle). `tentacle daemon --pair` exists (`main.ts:446`).
- **P2 — a paired name is matchable to a local daemon.** A daemon record carries
  `serveId` (`packages/daemon/src/device-store.ts:1370-1375`); its direct
  addresses are `…/s/<serveId>/e2e` and its relay one `…/d/<serveId>/e2e`
  (`device-store.ts:1371`, `ps-view.ts:183-192`). A paired record holds the
  addresses it was paired with (`connect-store.ts:66`, `addresses`) and its
  `name` (`connect-store.ts:53`). serveId is the project's persistent relay id,
  so it survives daemon restarts.
- **P3 — the PORT is already the real one.** The record is written with
  `port: server.port` (`packages/cli/src/serve.ts:1310`), Bun's bound port
  (`packages/daemon/src/ws-server.ts:546`); pinned for `port: 0` by
  `packages/cli/test/serve-devices.test.ts:128-140` (`record.port` =
  `handle.port` > 0). `ps` prints `record.port` (`ps-view.ts:212`). So this
  requirement needs no code, only a ps-level pin (Tests T5); it is NOT a
  red-before-green item.
- **P4 — the tty is not recorded.** A presence record has pid, sessionId, cwd,
  place, turn, since, title only (`tui-presence.ts:35-45`, written at `:197-209`).
- **P5 — one width rule exists.** `padColumns` (`ps-view.ts:14`, re-exported
  `kept.ts:398`): 3 spaces, last column unpadded. `main` already reads a width as
  `io.columns ?? process.stdout.columns` (`main.ts:651,1093`).
- **P6 — trust (§7) is untouched.** Every new cell is display; nothing is
  dialled, approved or executed by the hint. Text from a daemon record, a
  presence file or a pod stays `untrustedText`-cleaned (`ps-view.ts:7-9`). The
  paired-name lookup reads the laptop's OWN records; `connect <name>` still
  dials the record's pinned key (`connect-store.ts:57`), so a lying same-uid
  daemon record can at worst mislabel a row, never redirect a connection. The
  `connect` hint never falls back to dialling the matched daemon: it prints a
  command and exits non-zero, as today.

### Design

**D1 — sections: TUIS · DAEMONS · WORKLOADS** (each only when non-empty, one
blank line between, as `renderPsOverview` does today, `ps-view.ts:429-446`).
Wide layout (120 cols; mockup A with the owner's change):

```
TUIS
ID       WHAT                    FOLDER    TERMINAL                STATE     HOW TO OPEN IT
6d821d   only in this terminal   ~/trash   ttys000 · pid 95199     idle 7h   from that window (or /remote-control there)
3f0a11   on daemon blog          ~/blog    ttys002 · pid 1200      running   tentacle connect blog --resume 3f0a11
c0ffee   in docker ssa           —         ttys003 · pid 1300      idle      tentacle attach ssa

DAEMONS
FOLDER        NAME        PID     PORT   PHONES   SESSIONS   HOW TO OPEN IT
~/blog        blog        40112   4001   yes      2          tentacle connect blog
  a41f9c   draft post      waiting for you (1)   phone    tentacle connect blog --resume a41f9c
  3f0a11   fix typos       turn running          1 term   tentacle connect blog --resume 3f0a11
~/work        —           51230   4002   no       1          cd ~/work && tentacle --resume
  9b07e1   release notes   idle 2h               —        cd ~/work && tentacle --resume 9b07e1
~/assistant   assistant   84905   4001   yes      hidden ¹   tentacle connect assistant
¹ ~/assistant listens on the network: ps has no token for it — open it to see its sessions

WORKLOADS
NAME                ENGINE   WHERE   MOUNT        AGE   STATUS        HOW TO OPEN IT
tentacle-a1b2c3d4   docker   local   ~/ssa        2d    idle          tentacle attach tentacle-a1b2c3d4
  dcc0ce   ssa   idle   —   tentacle attach tentacle-a1b2c3d4
tentacle-c219402f   podman   local   ~/tentacle   26d   unreachable   podman machine start
```

- **TUIS** = one row per presence record (every place: local, daemon, pod —
  today daemon-place records are dropped, `ps-view.ts:286`). Columns: ID (short
  uid, `—` before a session opens), WHAT (`only in this terminal` / `on daemon
  <name|folder>` / `in <engine> <workload>`), FOLDER, TERMINAL (`<tty> · pid
  <pid>`, `pid <pid>` when no tty), STATE (`turn running` / `idle <age>`), HOW.
  Several TUIs on one session are several rows (each is a physical window).
- **DAEMONS** = one row per record, then its served sessions as indented
  sub-lines (two spaces). Daemon lines are padded among themselves, sub-lines
  among all sub-lines (two `padColumns` calls). Columns: FOLDER, NAME (D3; `—`),
  PID, PORT (`record.port`, P3), PHONES (`relayWord`: on→`yes`, off→`no`, `?`),
  SESSIONS (the count, `N+` when cut, `hidden ¹` for `needs_token`/`tls`, the
  fault's words — `not responding`, `other version (v12)`, … via `faultState` —
  for the rest), HOW. Sub-line: short id, title, state, clients (today's
  `stateCell`/`clientsCell`), HOW. The old STATE column goes (`ok` was noise;
  faults sit in SESSIONS). A session a TUI and a daemon both claim stays ONE
  sub-line under the daemon (today's dedup rule, `ps-view.ts:289-292`); the TUI
  still has its own TUIS row.
- **WORKLOADS** = today's `renderTable` columns + HOW (D4). A run's session is a
  sub-line under its workload ONLY while it is live: its relay is alive
  (`KeptRelay.pid`) or a TUI's presence names that workload. `RunFact` gains
  `live: boolean` (`relay.pid !== undefined`). A pod presence whose workload is
  in no kept index (today's `ps-view.ts:337-353` case) is a TUIS row only.
- **Footnotes** go on STDOUT right under DAEMONS (they explain a cell), numbered
  in first-appearance order, one per distinct reason: `needs_token` → `¹ <folder>
  listens on the network: ps has no token for it — open it to see its sessions`
  (`¹ <n> daemons listen on the network: …` when several); `tls` → `² <folder>
  serves TLS: ps does not dial it — open it to see its sessions`.

**D2 — HOW TO OPEN IT, one pure function per row kind** (`ps-how.ts`, D7):

| row | HOW |
|---|---|
| TUI, local | `from that window (or /remote-control there)` |
| TUI / served session on a paired daemon | `tentacle connect <name> --resume <short>` |
| on an unpaired loopback daemon (`classifyDaemonRecord` = found) | `cd <folder> && tentacle --resume <short>` |
| on an unpaired daemon ps cannot dial (token/tls) | `pair it: cd <folder> && tentacle pair` |
| TUI / session on a workload | `tentacle attach <workload>` |
| daemon row | the same three, without `--resume <short>` (paired: `tentacle connect <name>`; loopback: `cd <folder> && tentacle --resume`) |
| workload `state` running / up, or a live relay | `tentacle attach <name>` |
| workload `unreachable` | the engine's fix (`podman machine start`, `start Docker Desktop`), else `—` |
| workload `gone` (only under `-a`) | `tentacle rm <name>` |
| anything else | `—` |

`<folder>` is printed as a shell argument: `~/` kept literal, the rest
single-quoted when it holds anything outside `[A-Za-z0-9_./-]` (`'` →
`'\''`). **If `untrustedText` changed the text** (a control character, a cut
title — `untrusted-text.ts:12-15`), the cell is `—`: never print a command
that is not the exact one. The short id is the one the row shows (`shortIds`,
`ps-view.ts:363-365`), which `--resume` expands (`session-resume.ts:92`).

**D3 — NAME.** `pairedNameOf(record, computers)`: the `name` of the laptop's
paired record whose `addresses` contain one ending `/s/<serveId>/e2e` or
`/d/<serveId>/e2e`; two matches → the first by name (sorted); no `serveId` or no
match → `—`. Read via `listRecordNames` + `readRecord` (`connect-store.ts:156,177`);
an unreadable record is skipped (it already shows in `connect`'s own errors).

**D4 — workload unreachable hint.** Split `unreachableNote`
(`kept.ts:533-545`) so the fix text is one function `unreachableFix(engine,
reason): string | undefined` used by the note and the HOW cell (one source of
the words).

**D5 — width.** `PsDeps.columns?: number` (main passes
`io.columns ?? (process.stdout.isTTY ? process.stdout.columns : undefined)`).
Pure `pickLayout(columns, candidates)`: the first of **wide → compact → blocks**
whose longest line fits; `undefined` (piped) → wide (scripts get every column).
Compact = mockup «A 80»: TUIS drops FOLDER and folds TERMINAL into WHAT
(`in terminal ttys000`), DAEMONS drops NAME/PID/PORT (NAME is still in the HOW
command), WORKLOADS drops WHERE/MOUNT. Blocks = mockup «A narrow»: per item a head line,
an indented detail line, an `→ <HOW>` line. The decision is per whole output
(one layout for all three sections).

**D6 — `connect <x>` names the right command.** When `readRecord` says
`missing` (`connect-device.ts:316-319`), before `unknownName`, an injected
`explainMissing(arg)` gathers ps's facts (the same bounded gather as `ps`, D7)
and asks pure `connectHint(arg, facts, paired, home, cwd)`:
- arg = a ≥4-char hex prefix of exactly one live uid (TUI, served, run):
  ```
  dcc0ce is a session in the docker container ssa, not a paired computer
          open it with: tentacle attach ssa
  a41f9c is a session on daemon ~/blog, not a paired computer
          open it with: tentacle connect blog --resume a41f9c
  6d821d is open in another terminal (ttys000, pid 95199)
          open it from that window, or type /remote-control there to reach it
          from here and from your phone
  ```
  several uids → `<x> matches <n> sessions (<ids>) — give more characters`.
- arg contains `/` or starts with `~`/`.` → resolved against `cwd`/`home`,
  compared with each daemon record's `cwd`:
  ```
  ~/assistant is a folder; its daemon is paired as 'assistant'
          open it with: tentacle connect assistant
  ~/work is a folder; its daemon is not paired with this computer
          open it with: cd ~/work && tentacle --resume
  ```
  no daemon there → `<x> is a folder with no daemon running\n        open it with: cd <x> && tentacle`.
- nothing matches → today's line + `\n        see what you can open: tentacle ps`.
The HOW strings come from D2 (one source). Exit code and the `[error] ` prefix
are unchanged; `forget` (`connect-device.ts:358`) keeps plain `unknownName`.

**D7 — module split (AGENTS §7 pure modules).**
- `ps-view.ts` keeps the row facts; `psRows` returns `{ tuis, daemons (with
  their sessions), workloadSessions, notes }` instead of the flat `rows`.
- New `ps-how.ts` (pure): D2's table, the shell-argument rule, `pairedNameOf`,
  `unreachableFix` re-use, `connectHint`.
- `ps-cmd.ts`: extract `gatherPsFacts(deps)` (today's `:241-288` body) so `ps`
  and `explainConnectTarget` share it; add the tty read and the paired records.
- tty: reader-side, ONE `ps -o pid=,tty= -p <pid,…>` for all presence pids
  (`LC_ALL=C`, like `psLine`, `run-state.ts:390-396`), injectable as
  `PsDeps.ttysOf`; `??`/`?`/failure → no tty. No presence-format change (P4):
  no version bump, an older TUI's record shows the tty too.

**D8 — flags.** `ps` (plain) = D1. `--daemons` = the DAEMONS section (with
sub-lines and footnotes); `--daemons -q` pids (unchanged); `--daemons -v` blocks
gain `name` and `how`. `--sessions` stays the scripting view: a flat table of
every live session (ID WHAT STATE HOW), the union of TUI-held, daemon-served and
live-run sessions, one row per uid; `-q` = their short ids (unchanged meaning).
`-v` = one block per TUI, daemon (+ sessions) and live run, with pid, port, tty,
full folder, HOW. Usage text (`main.ts:384-391`) re-worded: «open TUIs, running
daemons with the sessions they serve, kept workloads».

#### Orchestrator decisions

- **OD1 — no «N saved conversations» footer.** Recommended: omit. `ps` reads no
  session log today (`ps-cmd.ts:244-257`); a count would need a scan of every
  project dir under `<configDir>/sessions/`, and `--resume` is per-folder, so a
  machine-wide number points nowhere. The empty state carries the pointer
  instead: `No TUIs, daemons or workloads.` + dim `start one: tentacle  ·  keep
  one running for your phone: tentacle daemon --pair` (mockup edge «no rows»).
- **OD2 — tty read by `ps`, not written by the TUI** (D7): no on-disk format
  change, works for already-running TUIs.
- **OD3 — PORT kept in DAEMONS** (the mockup's A dropped it; the owner's brief
  asks for the real port): wide layout only; compact drops it.
- **OD4 — `--sessions` kept** as the flat live-session view for scripts and
  `-q`; it lists served/held sessions, which the owner distinguishes from
  disk-only conversations.
- **OD5 — the connect hint dials daemons** (bounded `PS_DAEMON_TIMEOUT_MS`,
  `ps-cmd.ts:49`) only on the error path, and only for an id-shaped or
  path-shaped argument.
- **OD6 — a daemon session with no client is still a sub-line** (it is loaded and
  served; CLIENTS says `—`).

### Files

1. `packages/cli/src/kept.ts` — `unreachableFix` split out of `unreachableNote` (D4).
2. `packages/cli/src/ps-view.ts` — `PsFacts` + `ttys`, `computers`; `RunFact.live`;
   `psRows` regrouped (D1); renderers for TUIS / DAEMONS(+sub-lines, footnotes) /
   WORKLOADS(+HOW, sub-lines), compact + blocks, `pickLayout`, empty state; keep
   `faultState` (used by `daemon-stop.ts:112`) and `listDaemonSessions`' shape.
3. `packages/cli/src/ps-how.ts` (new, pure) — D2, D3, D6's `connectHint`.
4. `packages/cli/src/ps-cmd.ts` — `gatherPsFacts`, `ttysOf`, paired records,
   `columns`, `explainConnectTarget`.
5. `packages/cli/src/connect-device.ts` — `connectComputer` deps gain optional
   `explainMissing?: (arg: string) => Promise<string | undefined>`.
6. `packages/cli/src/main.ts` — wire `columns`, `explainMissing`; usage text.
7. Tests (below); `changelog.d/ps-how-to-reach.changed.md`:
   `- **\`tentacle ps\` says what each live thing is and how to open it.** Sections are now TUIS, DAEMONS (with the sessions each serves) and WORKLOADS; every row ends with the exact command to open it, a daemon shows its paired name, a daemon ps cannot read says why in a footnote, and \`tentacle connect <ps id|folder>\` names the command that works.`
8. `docs/feat/tentacle-ps-sections.md` — one line pointing here (the sections changed).

### Failure modes

- **Daemon not responding / other version / cut listing** → its row keeps the
  fault words in SESSIONS, no sub-lines; `N+` and the STDERR note as today. HOW
  still printed (opening it is how to find out).
- **Token/TLS daemon** → `hidden ¹/²` + footnote; never a guessed count.
- **Paired record unreadable / two records match** → skipped / first by name;
  NAME `—` falls back to the loopback/pair HOW, never a wrong `connect`.
- **tty read fails or `ps` absent** (a minimal Linux) → TERMINAL `pid N`; never
  blocks (one `spawnSync`, no network).
- **Untrusted text altered** (control char in a cwd, cut name) → HOW `—`; the
  cell never shows a command different from the one that works. A folder with
  `'`/spaces/`;` → single-quoted.
- **Race: a TUI exits / a session archives between gather and render** → the
  printed command fails with today's honest error; `ps` is a snapshot (as today).
- **Hand-over in flight** (TUI says local, daemon lists it) → daemon sub-line
  wins, TUI row says `on daemon …` only if its presence says so (no guessing).
- **No rows** → the empty state (OD1). **Piped** → wide layout, no truncation.
- **`connect` hint gather times out** → falls back to the "nothing matches"
  text; the exit code is today's.
- **Ambiguous id prefix** → listed, never a pick.
- **Version skew:** no protocol, presence or daemon-record change; no
  `protocol.d/` note.

### Tests

Red first on `main` (they assert strings/sections that do not exist), then green.
Pure tests use plain fact objects like the repro (no IO).

- **T1 `ps-view.test.ts` sections** — the repro's facts render `TUIS`, `DAEMONS`,
  `WORKLOADS` and never a top-level `SESSIONS`; a served session appears as a
  sub-line under its daemon and not elsewhere; a non-live run (relay dead, no
  TUI) has no sub-line; a daemon-place and a pod-place presence each get a TUIS
  row (today dropped/merged — mutation: restore the `place.kind !== "local"`
  skip and T1 must fail).
- **T2 `ps-how.test.ts` HOW table** — every D2 row; the shell-argument rule
  (`~/a b`, `~/it's`, `/x;rm`); an `untrustedText`-altered cwd → `—`; the short
  id printed equals the row's ID.
- **T3 `ps-how.test.ts` NAME** — `/s/<id>/e2e` and `/d/<id>/e2e` both match; no
  serveId → `—`; two matches → first by name; another project's serveId → `—`.
- **T4 footnotes** — `needs_token` → `hidden ¹` + its line; `tls` → `²`; both →
  numbered in appearance order; `not_responding` → words, no footnote.
- **T5 PORT** — a record with `port: 54321` shows `54321` in DAEMONS (pins P3 at
  the ps layer; green on `main` too, by design — the record-side pin is
  `serve-devices.test.ts:128-140`).
- **T6 layout** — `pickLayout`: `undefined` → wide; 80 → compact; 56 → blocks;
  every line of the chosen layout ≤ columns for the repro's facts.
- **T7 `ps-cmd.test.ts`** — `gatherPsFacts` with an injected `ttysOf` and dial
  fakes (existing `PsDial` seam, `ps-cmd.ts:56`); TERMINAL shows the tty; a
  throwing `ttysOf` → `pid N`; empty state lines; `--sessions -q` still prints
  the same short ids as today for the same facts.
- **T8 `connect-device.test.ts`** — `connectComputer` with `explainMissing`
  returning text → that text is the error; returning `undefined` → today's
  message + `see what you can open: tentacle ps`; `forget` unchanged.
  `ps-how.test.ts` `connectHint`: each D6 frame verbatim (pod id, daemon id,
  terminal id, paired folder, unpaired folder, no-daemon folder, ambiguous
  prefix, nothing).
- Existing `ps-view.test.ts` / `ps-cmd.test.ts` / `ps-dispatch.test.ts`
  assertions on `SESSIONS`/`RELAY`/`STATE` are updated, not deleted — each
  changed expectation listed in Execution.

## Execution

*— claude-sonnet-5-5, 2026-12-01*

**PARTIAL — STOPPED.** The two OWNER AMENDMENTs (`bab70a43` 18:55,
`a491981f` 18:57) landed while the approved variant-A Implementation was being
built. Amendment 2 overrides its layout; **it is NOT implemented**. The tree
holds variant A, green on its own tests, uncommitted. Do not merge it as is.

**Load-bearing check (holds, by reading):** `psRows` drops archived entries,
`readPresence` sweeps dead holders (`tui-presence.ts`), a run is live by
`KeptRelay.pid` (`kept.ts`); `ps` reads no session log (`gatherPsFacts`).
**Repro:** the Context's; its output was not re-run on untouched code.

**Handoff — survives amendment 2:**
- `kept.ts`: `unreachableFix` (D4), `workloadCells` / `WORKLOAD_HEADER`.
- `ps-how.ts` (new): `howOf`, `howWorkload`, `shellFolder`, `pairedNameOf`,
  `connectHint`, `hintable`.
- `ps-view.ts`: `psRows` → `{ tuis, daemons (+served), workloadSessions, notes }`,
  `liveSessions`, `--sessions` / `-v` / `-q` renderers (D7/D8).
- `ps-cmd.ts`: `gatherPsFacts`, `ttysOfPids`, paired records,
  `explainConnectTarget`, `columns`.
- `connect-device.ts` (`explainMissing`, `MissingComputerError`,
  `connectErrorText`), `main.ts` wiring and usage text.

**Handoff — to replace:** `ps-sections.ts` (sections, wide/compact/blocks,
footnotes, `--daemons` table), `ps-sections.test.ts`, the DAEMONS-table
assertions in `ps-cmd` / `ps-dispatch` tests; `PsDeps.columns` if unused.

**To do:** amendment 2 (one table `NAME ENGINE WHERE STATE SESSIONS`, one
`open:` line, `-o wide`) — it has no Files/Tests plan yet, and leaves open what
`--daemons` / `--sessions` / `-v` print beside it; changelog fragment (not
written: its words depend on the layout); `tentacle-ps-sections.md` pointer.

**Drift from variant A:**
- The connect prefix is `[connect error] `, not D6's `[error] `, and `main`
  flattened the message to one line: only `MissingComputerError` keeps its
  lines, each cleaned.
- `connectHint` takes `{sessions, shorts, daemons, home, cwd}`; an absolute
  folder argument is shown as `~/…` (the shell expands a typed `~`).
- New module `ps-sections.ts`; compact shortens two cells (mockup «A 80»);
  footnotes wrap to the width.

**Existing expectations changed:** empty text; `--sessions` header →
`ID WHAT STATE HOW TO OPEN IT`; `--daemons` header → `FOLDER NAME PID PORT
PHONES SESSIONS HOW TO OPEN IT`; TLS cell → `hidden ¹` + footnote; HOW appended
to workload line matches; `-v` is blocks per TUI / daemon / run;
`ps-view.test.ts` rewritten (fixtures in `test/support/ps-facts.ts`): a fault is
no longer a session row, a TUI with no session is not in `--sessions`, two
terminals are two TUI rows.

**Mutations (each reverted):**
- `psRows` keeps only `place.kind === "local"` TUIs → 37 pass, 2 fail (T1 «a
  daemon-place and a pod-place presence each get a TUIS row»; «a TUI on a daemon
  ps cannot read…»).
- `connectComputer` ignores `explainMissing` → 5 pass, 3 fail (the hint, the
  fallback, `main`'s wiring).
- Red-before-green against `main`'s code: **not done**.

**Gate:** 11 touched/covering test files 218 pass, 0 fail; `biome check
packages/cli/src packages/cli/test` clean. Full suite / typecheck not run
(`tsc -p packages/cli` alone reports errors in files not changed here).

**For review (unverified):** D2 prints `tentacle attach <name>` for a TUI on a
pod that is in no kept index (a plain `run --rm`); `attach` may not resolve it.

**Git state:** part of the work is STAGED (not by this executor) and is older
than the working tree; `ps-how.ts`, `ps-sections.ts` and the new tests are
untracked. Commit with all of `packages/cli` added, never the index alone.

### Fix round 1

*— claude-sonnet-5-5, 2026-12-01*

1. **HIGH, amendment 2: done.** New `ps-table.ts` replaces `ps-sections.ts`
   (and its test): one `NAME ENGINE WHERE STATE SESSIONS` table, rows ordered
   tui, daemon, docker, podman, kubernetes; one dim `open:` line (`tentacle …`
   and daemon commands, de-duplicated; engine fixes stay in the stderr
   notices); `-o wide` (`--output`) adds `PID PORT AGE HOST`. Sections,
   sub-lines, footnotes, compact/blocks and `PsDeps.columns` are gone.
2. **Fragment and pointer:** `changelog.d/ps-how-to-reach.changed.md`; one line
   in `tentacle-ps-sections.md`.
3. **`attach` for an unindexed pod:** `--engine` is added unless the kept index
   holds that name exactly once, on that engine (`PsFacts.kept`, `ps-view.ts`
   `tuiOf`); a kept name on two engines is scoped too (`howWorkload`); an unknown
   engine gives no command. **Unverified:** presence records no namespace or
   context, so a plain `run --rm` outside the defaults may also need `-n` /
   `--context`; check by running one there and pasting the printed command.
4. **Red before green:** `ps-table.test.ts` (command boundary only) was 3/3 red
   on the branch before the fix, and 3/3 red against `main`'s sources (a
   scratch copy importing the main checkout), on assertions: `SESSIONS` /
   `DAEMONS` sections, no `open:` line, no wide columns. The `-o wide` dispatch
   test was red (12 pass, 1 fail) before the `main.ts` / `flags.ts` wiring.
   This covers amendment 2, not the older `connect` hint tests.

**Choices the amendment left open:** `--sessions`, `-v`, `-q` are unchanged
(D8); `--daemons` is the same table with daemon rows only, no `open:` line;
`-o wide` with `-q`, `-v`, `--sessions` or `--workloads` is a usage error. A
daemon fault is shown in SESSIONS. Attached kinds carry no counts (`phone`,
`connect`, `other`, `attached`): per-session counts summed would count one
client twice. A local TUI adds nothing to `open:`. HOST is the old WHERE.

**Expectations changed:** `ps-cmd` / `ps-dispatch` now assert table rows, the
`open:` line, the five-column `--daemons` header and `hidden (TLS)`; the
`columns` layout test is deleted; the properties of `ps-sections.test.ts` that
still apply moved to `ps-table-cells.test.ts`.

**Mutations (each reverted):**
- unindexed pod gets no `--engine` (`indexed = true`) → 12 pass, 2 fail.
- engine order reversed → 11 pass, 3 fail.
- `connect` for any terminal client (`terminal > 0`) → 13 pass, 1 fail.
- `main` passes `wide: false` → dispatch 12 pass, 1 fail.

**Gate (narrow):** `ps-*` + `connect-hint`: 92 pass, 0 fail; the wider run with
`connect-device`, `kept`, `flags`, `cli-strict`, `daemon-stop`,
`engine-select`: 255 pass, 0 fail; `biome check packages/cli/src
packages/cli/test` clean. Full suite and typecheck: the orchestrator's.

## Review

*— (pending)*

**REQUEST-CHANGES.** *— claude-opus-5-5, 2026-12-01* (fresh context; same family as the planner, a different model from the executor)

1. **HIGH: owner amendment 2 is not implemented.** The header says it OVERRIDES the layout, but `ps-sections.ts:178-290` still renders the variant-A TUIS / DAEMONS / WORKLOADS sections (wide/compact/blocks, `HOW TO OPEN IT` column, footnotes). Amendment 2 asks for ONE `NAME ENGINE WHERE STATE SESSIONS` table, an `open:` line and `-o wide`. Execution itself says "Do not merge it as is", and the amendment has no Files/Tests plan yet.
2. **MEDIUM: the changelog fragment and the `tentacle-ps-sections.md` pointer are missing** (Files 7-8). This change is user-visible.
3. **MEDIUM (unverified): `ps-how.ts:86-87` prints `tentacle attach <name>` with no `--engine`** for a pod presence whose workload is in no kept index (a plain `run --rm`). `attach` falls back to the default engine (`main.ts:377`), so a docker/podman one may not resolve.
4. **MEDIUM: red-before-green on `main` was not shown** (§4/§9). Only mutations were run.

**Gate:** 6 touched test files, 91 pass / 0 fail. `bun run lint` is clean. `bun run typecheck` is clean. The full suite was not run (the layout is about to be rewritten).
**Mutation:** `shellFolder` without its quoting (`ps-how.ts:58`) → ps-how.test 10 pass / 1 fail. Reverted, and the tree is byte-clean.
**Attacks:** amendment conformance (found #1). The shell-quote mutation (holds). The trust rule P6: hints are display only, and `connect` still dials the pinned record (holds). The attach-for-an-unindexed-pod case (#3).
**Executor:** it reported the partial state honestly and flagged #3 itself.

### Round 2

**APPROVE-WITH-NITS.** *— claude-opus-5-5, 2026-12-01* (fresh context; a different model from the executor)

**Round-1 findings:**
1. **Amendment 2:** fixed. `ps-table.ts` renders one `NAME ENGINE WHERE STATE SESSIONS` table, then one `open:` line. `-o wide` is wired in `flags.ts:244` and checked in `main.ts:1428-1438`.
2. **Changelog fragment and pointer:** both present.
3. **`attach` hint engine:** `--engine` is added for an unindexed pod (`ps-view.ts:363`, `ps-how.ts:89-94`). An unknown engine prints no command.
4. **Red-before-green on `main`:** recorded in Fix round 1. Not re-run here.

**Mutations (each reverted, tree byte-clean after each):**
- M1, no `--engine` suffix in `attachHow`: 2 fail.
- M2, `indexed` always true: 2 fail.
- M3, the `-o` validation disabled in `main`: 1 fail.
- M4, the workload engine sort in `ps-table.ts` replaced by `sort(() => 0)`: **0 fail**.

**Nits:**
- (a) M4 shows that "grouped by engine" is not pinned for unsorted kept rows (`ps-table.ts:163`). The executor's "order reversed" mutation tested something different.
- (b) For an unindexed kubernetes pod, `attach … --engine kubernetes` may still need `-n`/`--context`. Already flagged as unverified.

**Regressions in the HEAD commit** (usage text: the `--engine` space, `-o` in the built-in skill): `builtin-skills`, `main` and `wiring` tests give 189 pass / 0 fail.

**Gate:**
- `ps-*` + `connect-hint`: 92 pass / 0 fail.
- `bun run lint`: clean.
- `bun run typecheck`: clean.
- Full suite: not run.
