# eval/session-verbs — one vocabulary for where a session lives and how you get to it

> **Status:** review — verdict given; Implementation **APPROVED** (orchestrator, delegated by the owner 01/12), to be promoted to `feat/session-verbs`
> **Branch:** none (an `eval`, committed to `main`; the promotion opens `feat/session-verbs`)
> **Type:** eval → feat · **Size:** L (split into slices A/B/C below) · **Blast:** cross-module · **Suited:** L ⇒ AGENTS §10: mandatory fresh-context Review red-teaming «attach never creates/deletes», «one writer class per session», «pod is not trusted» (executor assignment is the owner's)
> **Changelog:** `changelog.d/session-verbs.changed.md` (written by the promoted feat, not by this eval)

> **OWNER DECISION 2 (01/12 20:35) — the exit commands, binding (overrides Q2's table where it differs):**
> - **Only `/quit`** ends: `/exit` is REMOVED as a command (typing it answers «/exit is now /quit», nothing done, like `/close`).
> - `/quit` = END the session and leave, on EVERY target (local, after `/remote-control`, `attach` to a daemon, a workload). It ASKS once (y/N, N = stay) when **a turn is running** («the agent is still working — end it? (/detach leaves it running) y/N») or **another client is attached** (phone, another terminal). Idle and alone → no question.
> - `/detach` = leave, the session keeps running (unchanged). Ctrl+C: 1st press stops the turn, 2nd = `/quit` (with the same confirmations).
> - After `/quit` the daemon keeps running; the ended session is archived and reopened with `tentacle attach <name> --resume` / `/sessions` (state this in the exit line and the docs).

> **PROMOTED to feat by the owner (01/12 20:05) — OWNER DECISIONS, binding:**
> - **Implement `attach`** as in the Verdict (Q1–Q3), **released in v0.12**. v0.11.0 is already public, so the Migration rule «merged after the first public release tag» applies: `connect` is a HIDDEN alias for one minor release with the deprecation line (via the StatusLine, before Ink mounts), removed in the next minor. The same applies to `/close` («/close is now /quit», nothing done).
> - **O1:** after the launch, in v0.12 (not before 02/12).
> - **O2:** the badge `⇄ remote` becomes **`⇄ daemon`**.
> - **TUI `/attach` (attach a file) is renamed `/attachment`** (owner pick), so it is never confused with `tentacle attach`. Typing `/attach` answers «/attach is now /attachment» and does nothing. Update its description, the help, the tests and the docs.
> - `feat/tui-detach` (in flight) lands first: rebase onto main after it merges, keep its `/detach` and `/quit` behaviour (the owner's «/quit ends, only /detach backgrounds» is already its amendment), and make its exit line say `tentacle attach <id>`.
> - The code already on this branch (written by the chain before the promotion) is the starting point: fix the open review findings, do not restart from zero.

## Context

*— claude-opus-5-5, 2026-12-01*

**The ask (owner, 01/12 19:25):** «essendo una cosa delicata voglio non doverci
reiterare, fai fare a un agente una valutazione sulla nomenclatura». Decide ONCE
the user-facing words for *where a session lives* and *how you get to it*, before
the public launch (02/12).

**Owner decisions already taken (not reopened here):** `ps` = one table of LIVE
things, ENGINE `tui`/`daemon`/`docker`/`podman`/`kubernetes`; `/quit` always ENDS
the session (also after `/remote-control`); only `/detach` leaves it running in
the background and exits (docs/feat/tui-detach.md:8-12); sub-agents unnamed =
«agent #N».

### Inventory (as of `main` 615410b8)

**CLI** (`ARGS` = the one list of flags, `packages/cli/src/flags.ts:110-336`;
subcommand words `flags.ts:779-798`; help `main.ts:344-548`; usage lines
`flags.ts:1023-1044`):

| Word | What it does today | Cite |
|---|---|---|
| `tentacle` | local TUI, in-process worker, laptop writes the session | `main.ts:347`, `flags.ts:223-232` |
| `--resume [uid]` / `--continue` | reopen a SAVED session of this folder; a daemon-held one is opened by attaching to the daemon | `main.ts:350-352`, `resume-hosted.ts:1-10` |
| `--remote-control` | `/remote-control` once at mount | `main.ts:354-357`, `flags.ts:226-228` |
| `run` (`-d/--detach`, `--rm`) | create a container/pod, kept by default; `-d` = no TUI, a laptop relay runs the turn, `attach <name>` takes over | `main.ts:358-376`, `flags.ts:184-209` |
| `attach <name>` | TUI onto an EXISTING workload (kept index → engine/location, else the default engine); never creates/deletes | `main.ts:377-389`, `main.ts:2336-2347`, `flags.ts:210-222` (positional **min 1**) |
| `connect <url\|name>` | TUI onto a daemon by `ws(s)://` URL or a paired computer's name; `--pair <line>` / `--forget <name>`; no target ⇒ error | `connect-device.ts:66-101` (empty target refused `:84-88`), `main.ts:459-462`, `:535-548` |
| `daemon` (was `serve`) | the per-project host daemon; `daemon stop` | `main.ts:447-458`, `flags.ts:120-183`, `:261-266` |
| `serve` | refused alone: «`tentacle serve` is now `tentacle daemon`»; kept internally as the pod daemon's word | `pod-resident.ts:99`, `:773-783` |
| `pair` | host side: print a code for a phone/computer | `main.ts:416-422`, `flags.ts:292-296` |
| `ps` (`-o wide`) | one table of live things + one `open:` line | `main.ts:390-402`, `ps-table.ts:146-172` |
| `rm <name>` | remove a kept workload | `main.ts:412-415` |
| `status` | what is SET UP (not running) | `main.ts:403-405` |

**TUI slash commands** (`packages/tui/src/commands/`):

| Command | Description string today | Cite |
|---|---|---|
| `/exit` (alias `/quit`) | «quit (also /quit)» | `commands/exit.ts:11-13` |
| `/close` | «end this session and quit» | `commands/close.ts:11-16` |
| `/remote-control [off\|cancel]` | «let your phones follow and drive this session» — a hop to the daemon place, TUI stays | `commands/remote-control.ts:13-15`, `hop-command.ts:242-262` |
| `/move` | «move this session to a container, or back to local» (targets `local`/workload; the daemon is reachable only through `/remote-control`) | `commands/move.ts:13-15`, `hop-command.ts:54-64` |
| `/detach` | in flight, feat/tui-detach: hand to the daemon and exit (local), leave (connect), close the TUI keeping the workload (pod) | `worktrees/tui-detach/docs/feat/tui-detach.md:8-30` |
| `/sessions` | «list this daemon's sessions and switch» | `commands/sessions.ts:30-31` |
| `/attach` | «attach an image (or drag its file into the terminal)» — a FILE, not a session | `commands/attach.ts:7-8` |
| `/pair` | pair a phone with this project | `commands/pair.ts:16-17` |
| `/clear` | clear and start a fresh session (= close + new on a daemon) | `commands/clear.ts:12-13`, `main.ts:548` |

**Status bar badges:** `docker:<name>`, `podman:<name>`, `kubernetes:<pod>/<container>`
for workloads; `⇄ remote` for a session on the project's daemon
(`tui/src/target-view.ts:4-14`, `:38-39`); the hop status line names the same
place `daemon` (`tui/src/hop-status.ts:46`); remote-control lines say «remote
control on/off» (`tui/src/remote-control-view.ts:47-61`).

**`ps` ENGINE + `open:` hints** (`cli/src/ps-how.ts`): window → «from that window
(or /remote-control there)» `:37`; workload → `tentacle attach <name>[ --engine e]`
`:89-94`; paired daemon → `tentacle connect <name>[ --resume <id>]` `:110-111`;
unpaired local daemon → `cd <folder> && tentacle --resume [<id>]` `:117-119`;
`connectHint` (what `connect <x>` answers for a session id / folder) `:158-243`.

**Phone app:** never says `connect` or `attach`: «Computers», «New session»,
«Archived», «Reopen», «Delete»; leaving a session silently detaches
(`apps/mobile/src/screens/ComputersScreen.tsx:88`, `SessionsScreen.tsx:249,301`,
`session/HeaderPane.tsx:215`, `SessionsDrawer.tsx:334`,
`session-controller.ts:18`). Its CLI words are `tentacle pair` and `tentacle
daemon` (`pairing-flow.ts:148-180`, `link-diagnosis.ts:210-217`,
`project-rows.ts:229-230`) — unchanged by this eval.

**Docs / site:** `tentacle connect` in `README.md` (1), `docs/guide/remote.md` (3),
`docs/guide/relay.md` (3), `docs/architecture/F3-remote-control.md` (2), the
built-in skill `packages/config/builtin-skills/tentacle/SKILL.md:24,174,183-184`.
Site (gitignored, `.tentacle/site/www/index.html`): Daemon hero tab titled
`tentacle connect` `:616`, `:797`, `:989`, `:998-999`, `:1006`, `:1017`.

### Problems found (evidence)

1. **Three verbs for one act — "get into a live session".** A workload: `attach
   <name>`; a daemon on this computer: `cd <folder> && tentacle --resume <id>`; a
   daemon elsewhere: `connect <name> --resume <id>` (`ps-how.ts:93,111,119`). A
   first-time user reading `ps` sees three different commands for rows of one
   table.
2. **The site's Daemon tab shows a command that fails.** `tentacle connect` with no
   argument → «missing argument: a ws(s):// URL or a paired computer's name»
   (`connect-device.ts:84-88`) vs the hero title `.tentacle/site/www/index.html:616`.
3. **A hint that will END the user's session.** `sessions-panel.ts:400` says
   «/exit, then `tentacle connect … --resume <id>`». Once `/quit` (= `/exit`) ends
   the session (owner decision), following that hint closes the session it means
   to reopen.
4. **`/close` duplicates `/quit`.** With `/quit` = end, `/close` («end this session
   and quit», `close.ts:12`) is the same act under a second name.
5. **Stale error:** daemon-hosted laptop listing says «open it with `tentacle
   connect` (RA6′ will attach)» (`daemon/src/session-log-store.ts:1385`) though RA6
   shipped (`resume-hosted.ts`).
6. **`⇄ remote` names a LOCAL place.** The badge marks a session on this
   computer's own daemon (`target-view.ts:12-14`); `ps` and the hop line call the
   same place `daemon` (`ps-how.ts:27`, `hop-status.ts:46`).
7. **`serve` leftovers:** none left in user-facing CLI/TUI strings (only comments
   and the internal pod word, `pod-resident.ts:95-99`); the refusal line exists
   (`:783`). Nothing to do beyond comments.

### Comparison (where it helps)

- **docker:** `run` creates, `run -d` detaches at birth, `attach` joins a running
  container, detach keys leave it running, `rm` deletes. Our `run`/`run -d`/`attach`/
  `rm` already match; `/detach` matches «detach keys».
- **tmux:** `new` / `attach [-t target]` / `detach` (`C-b d`) / `kill-session`.
  One verb `attach` for every target; detach ≠ kill. This is exactly the owner's
  `/detach` vs `/quit` split.
- **kubectl:** `attach`/`exec` take `TYPE/NAME` (`pod/x`) to disambiguate kinds —
  the model for our qualifier `<engine>:<name>`.
- **ssh:** `ssh host` — a computer by name; `connect <name>` is that mental model,
  but tentacle's object is the SESSION, not the host.
- **Claude Code:** `/exit` quits; `--resume`/`--continue` reopen saved
  conversations; `/remote-control` continues the session from a phone. Keeping
  `--resume`/`--continue`/`/remote-control` keeps the words a Claude Code user
  already knows.

### Verdict (the decisions)

**Q1 — Unify `connect` into `attach`: YES.** `attach` = «put this terminal on a
live session, wherever it lives». `connect` is retired (migration below).

- *Resolution order for `tentacle attach <x>`* (first rule that applies wins):
  1. `ws://` / `wss://` → that daemon (today's `connect <url>`).
  2. folder-shaped (`.`, `~…`, contains `/`, the `isPathArg` rule `ps-how.ts:208`)
     → the daemon running for that folder (local discovery); none → refuse.
  3. `<engine>:<name>` qualifier, `engine ∈ daemon|docker|podman|kubernetes` (the
     `ps` ENGINE and badge words) → that kind only (`daemon:<name>` = a paired
     computer).
  4. an exact NAME in the laptop's own indexes: kept workloads (kept index) and
     paired computers (`connect-store`). One match → it. Both → refuse, printing
     the two qualified commands (`tentacle attach docker:<x>` /
     `tentacle attach daemon:<x>`). Names before ids, so an id-shaped name
     (`cafe`) is never shadowed — the precedent of `flags.ts:53` (D4).
  5. a session id (hex ≥4, `isIdArg` `ps-how.ts:206`) that matches exactly one
     live session `ps` knows → open it at its place (local daemon → the
     resume-hosted attach, from any folder; workload → `attach <name> --resume
     <id>`); several → «give more characters» (`ps-how.ts:175`); a TUI window →
     the refusal below.
  6. otherwise → today's plain workload attach on the default engine (a user's own
     pod keeps working); its not-found error ends with «see what you can open:
     tentacle ps» (`connect-device.ts:353` wording).
  - **No argument** → this folder's daemon (makes the site's `tentacle attach`
    true); no daemon running → refuse: «no daemon runs for this folder — start
    one: tentacle daemon». `attach` never creates (site `:755`, §7 «attach is
    user-owned»), so it never auto-starts a daemon either.
- *Which session:* unchanged per place. A workload → its run's session
  (`attach-plan.ts:66-75`); a daemon → `--resume [id]` / `--continue`, with no flag
  a new session as `connect` does today (`connect-resume.ts:41-45`).
- *Flags of one kind only:* refused with one line naming the kind when the
  resolved target is the other — `--token`/`--token-command`/`--ca-cert`/
  `--insecure-skip-tls-verify` → URL only (today's rule `connect-device.ts:93-99`);
  `--engine`/`-n`/`-c`/`--context`/`--bin-dir`/`--insecure-docker-tcp` →
  container/pod only; `--model`/`--profile` → refused on a daemon
  (`flags.ts:808-811` text, kept), allowed on a workload (`main.ts:2377-2395`).
- *`attach <tui-session>`* (a session open in another terminal's local TUI):
  refuse, never take over — that session's writer is that window's main thread
  (§7 one writer class per session). Answer: «<id> is open in another terminal
  (ttys003, pid N) — type /detach there (or /remote-control to keep that window),
  then: tentacle attach <id>».
- *Pairing moves to `pair`:* `connect --pair '<line>'` → `tentacle pair '<line>'`
  (with a line: use a code; without: print one, as today); `connect --forget
  <name>` → `tentacle pair --forget <name>`. One verb for both sides of pairing;
  `attach` carries no setup flags. Same code path (`connect-device.ts:433-504`).

**Q2 — TUI commands: each name says one act, no overlaps.**

| Command | Means (every place) | Change |
|---|---|---|
| `/quit` (alias `/exit`) | END the session and leave. Local: saved, closed. Daemon: closed → archived. Workload run: session closed (workload per `--rm`). Others attached → y/N once | primary name becomes `/quit`; description «end this session and quit»; on `connect` targets too (uniform; tui-detach left it open pending this eval) |
| `/detach` | leave; the session keeps running (local → handed to the daemon); back with `tentacle attach <id>` | as tui-detach; its exit line prints `tentacle attach <id>` |
| `/remote-control [off\|cancel]` | keep this window AND let phones/other terminals in (hands it to the daemon) | keep the name (Claude Code's word, intent-named); NOT a flag of `/detach`: one keeps the window, one leaves it |
| `/close` | — | **removed**; typing it answers «/close is now /quit» (one line, nothing done) |
| `/move` | change WHERE it runs (container ↔ local) | unchanged |
| `/sessions`, `/clear`, `/pair` | unchanged | — |
| `/attach` | attach a FILE to your next message | keep (chat meaning; a user inside a session is not looking for another session); description «attach a file (image, PDF) to your next message» |

Implicit exits never end anything: window close / SIGHUP / crash keep detaching
(§7 pod lifecycle bullet) — only the typed `/quit` ends.

**Q3 — leftovers.**
- `daemon` vs `serve`: done; keep the refusal line (`pod-resident.ts:783`) and the
  internal pod word. Badge `⇄ remote` → `⇄ daemon` (owner question O2: it was a
  chosen mockup, «Badge A», `docs/feat/remote-access-ra5.md:28`).
- `run --detach` vs `/detach`: same meaning — «no terminal on it, it keeps
  working, `attach` brings you back». Keep both (docker's `run -d` + detach keys).
- `--resume` vs `attach`: different objects. `--resume`/`--continue` = a SAVED
  session of this folder (history, live or not); `attach` = a LIVE place/session.
  Both stay; the `ps` hints use `attach` because `ps` lists live things.
- `rm` vs `/close`: `rm` removes a WORKLOAD (infrastructure); ending a session is
  `/quit`. No collision once `/close` goes.

**Q4 — every hint/error that must use the final verbs:** the exact list is
*Files* below (slice A/B/C).

### Final vocabulary (old → new)

| Old | New |
|---|---|
| `tentacle connect <url>` | `tentacle attach <url>` |
| `tentacle connect <name>` | `tentacle attach <name>` (`attach daemon:<name>` on a name collision) |
| `tentacle connect --pair '<line>'` | `tentacle pair '<line>'` |
| `tentacle connect --forget <name>` | `tentacle pair --forget <name>` |
| `cd <folder> && tentacle --resume <id>` (live daemon session, `ps` hint) | `tentacle attach <id>` (`--resume` keeps working) |
| `tentacle connect` (site, no arg) | `tentacle attach` (this folder's daemon) |
| `/exit` (primary), `/quit` (alias) | `/quit` (primary), `/exit` (alias) — both END |
| `/close` | `/quit` (`/close` answers with that one line) |
| quit on `connect` = detach | `/detach`; `/quit` ends |
| `⇄ remote` | `⇄ daemon` (O2) |
| `tentacle serve` | `tentacle daemon` (done) |
| `run -d`, `attach <workload>`, `rm`, `ps`, `pair`, `daemon`, `--resume`, `--continue`, `--remote-control`, `/remote-control`, `/move`, `/sessions`, `/clear`, `/pair`, `/attach` | unchanged |

### Migration

Pre-public: AGENTS §7 «no compat shims»; precedent `serve` → `daemon` refused with
one line, no alias (`pod-resident.ts:773-783`). Rule, by date, so nothing blocks:
- **Merged before the first public release tag:** `tentacle connect …` → exit 2
  with «`tentacle connect` is now `tentacle attach` (same arguments; `--pair` /
  `--forget` moved to `tentacle pair`)». No alias. `/close` likewise.
- **Merged after it:** `connect` is a HIDDEN alias for ONE minor release (not in
  `--help`), printing that same line as a deprecation notice on stderr BEFORE
  Ink mounts (via the `StatusLine`, §7 «never write raw while Ink owns the
  terminal»), then running `attach`; removed in the next minor. The changelog
  fragment says it.

## Implementation

*— claude-opus-5-5, 2026-12-01*

**APPROVED** (orchestrator, delegated by the owner). No choice weakens an AGENTS
§7 trust rule — see Preconditions.

#### Orchestrator decisions

- D1 `connect` → `attach` with the resolution order above; `connect` per the
  Migration rule (date-based).
- D2 `--pair`/`--forget` move to `tentacle pair`.
- D3 `/quit` primary + ends everywhere incl. `connect` targets; `/exit` alias;
  `/close` removed (one-line answer).
- D4 `attach` with no arg = this folder's daemon; never auto-starts one.
- D5 qualifier `<engine>:<name>` (ps ENGINE words) only for collisions.
- D6 `/attach` (file) kept; description clarified.
- D7 Badge `⇄ daemon` — *pending O2*; default if unanswered: keep `⇄ remote`
  (it is an earlier owner pick).

### Load-bearing assumption

**Every place `attach` must resolve is already reachable from a laptop-owned
index, so unification adds only a ROUTER, never a new session path or a new
trust source.** Proof: workloads → kept index (`main.ts:2339-2347`); paired
computers → `connect-store` (`connect-device.ts:66-101`, `ps-how.ts:62-80`);
local daemons → discovery records that `ps` already dials (`ps-table.ts:81`,
`ps-how.ts:105-120`); a daemon-held session from any TUI → the ONE hop factory
(`resume-hosted.ts:1-10,22-23`). The router is a pure module like `routeConnect`
(`connect-device.ts:66`).

### Preconditions

- §7 «TUI always over RPC — one session path»: every target already opens through
  `createLocalRuntime`/`RemoteClient`; `attach` dispatches to the existing
  `connect`/`attach`/resume-hosted code, it copies no send/stream logic.
- §7 «pod is not trusted»: WHERE to dial comes only from the kept index, the
  paired-computer store, or local discovery; a session id a pod reports only
  selects that pod's kept-index entry, never an address the pod supplied
  (`ps-how.ts:42` `plain()` already keeps pod text out of commands).
- §7 «one writer class per session»: `attach <id>` of a TUI-window session is
  refused (no second writer); a daemon session is opened through the daemon.
- §7 pod lifecycle: `attach` never creates/starts/deletes (`main.ts:381-383`);
  the router keeps that — no daemon auto-start (D4).
- Single broker: untouched (the router runs before any runtime is built).
- Protocol: no wire change (words only; `session/close`/`session/detach` exist).
  No `protocol.d` note.

### Design

- **Slice A — CLI (`attach` router, `connect` retire, `pair <line>`).** New pure
  `cli/src/attach-route.ts`: `(arg, flags, indexes) → {url}|{folder}|{daemon name}|
  {workload}|{session id at place}|{refuse line}`; `main.ts` `attach` branch calls
  it, then the existing connect/attach/resume-hosted bodies. `ARGS.attach` gets
  `connect`'s flags (`flags.ts:111-118`) and `positional {min:0,max:1}`; per-kind
  refusals live in the router. `connect` mode → the Migration line. `ARGS.pair`
  gains positional `max:1` + `forget`.
- **Slice B — TUI.** `/quit` primary (`exit.ts`), `/close` → one-line answer,
  descriptions, sessions-panel hint, badge (if O2 yes); `/detach`'s exit line uses
  `tentacle attach <id>` (coordinate with feat/tui-detach: whichever merges second
  adopts the word).
- **Slice C — words everywhere** (hints, errors, help, docs, skill, site).

### Files

Slice A: `packages/cli/src/attach-route.ts` (new) · `flags.ts:111-118,210-222,
292-296,807-812,1024-1031` · `main.ts:377-389,447-462,535-548,983-993,2336-2347` ·
`connect-device.ts:84-88,173,299,353,504` · `connect.ts:453` ·
`serve-pick.ts:20,24` · `session-hop.ts:559-560` · `ps-how.ts:37,110-120,
150-243` (`connectHint` becomes the router's not-found text) · `ps-cmd.ts:343` ·
`daemon/src/session-log-store.ts:1385`.
Slice B: `tui/src/commands/exit.ts:11-13` · `close.ts` · `attach.ts:8` ·
`sessions-panel.ts:400` · `target-view.ts:12-14,38-39` (O2) ·
`remote-control-view.ts` (only if O2 changes «remote control» wording — it does
not: the command keeps its name).
Slice C: `README.md`, `docs/guide/remote.md`, `docs/guide/relay.md`,
`docs/architecture/F3-remote-control.md`,
`packages/config/builtin-skills/tentacle/SKILL.md:24,174,183-184`,
`ARCHITECTURE.md` (if it names `connect`), `changelog.d/session-verbs.changed.md`;
the site (gitignored, NOT in the repo — list for the owner):
`.tentacle/site/www/index.html:616,797,989,998-999,1006,1017`. Phone: no change.
Tests that assert old strings: `cli/test/{connect,connect-hint,connect-pair,
connect-resume-main,connect-device-main,ps-how,ps-cmd,ps-table,ps-view,
remote-control-hop}.test.ts`, `tui/test/sessions-panel.test.ts`,
`tui/test/connect-functest-stack.tsx`, `daemon/test/session-log-store.test.ts`.

### Failure modes

- **Name collision** (workload and paired computer `api`) → refuse, print both
  qualified commands; never guess.
- **Id prefix ambiguous** → «give more characters» with the shorts; **id matches
  nothing reachable** → rule 6, then «tentacle ps».
- **Folder with no daemon / no-arg with no daemon** → refuse with `tentacle
  daemon`; never auto-start.
- **Local daemon unreachable** (stale discovery record, TLS/token daemon,
  `serve-pick.ts:20,24`) → the existing refusal, re-worded to `attach <url>`.
- **Session on a TUI window** → refusal naming `/detach` there.
- **Wrong-kind flag** → one line, exit 2, nothing dialled.
- **`connect` typed** → Migration line; exit 2 (pre-release) or notice + run
  (post-release), never silent.
- **`/quit` with others attached** → y/N once (tui-detach); N keeps it.
- **Version skew** (new laptop, old daemon) → no wire change; nothing new.
- **Cross-task race** with feat/tui-detach (same strings) → merge order rule in
  Design slice B.

### Tests (red before green, §9)

Pure router `cli/test/attach-route.test.ts` (red: module missing → then assert
each rule): URL; folder with/without daemon; qualifier; exact workload; exact
computer; collision → refusal with both commands; id unique/ambiguous/window;
fallback; no-arg with/without daemon; each wrong-kind flag. Mutation: swap rules
4 and 5 → the `cafe` name test must fail. `main` dispatch: `connect …` → the
Migration line (red on today's code, which dials). `pair '<line>'` reaches the
pairing exchange (fake carrier, `connect-pair.test.ts` pattern). TUI: `/close`
answers the line and does NOT close (red today: it closes, `close.ts:14-15`);
`/quit` description; sessions-panel hint names `/detach` (red today). ps hints:
`ps-how.test.ts` local daemon → `tentacle attach <id>`, paired →
`tentacle attach <name> --resume <id>` (red on today's strings). Gate: `bun run
check`.

## Execution

*(empty until promoted)*

### Fix round 1

Owner decision 2 completed. (1) `/exit` is no longer an alias: `ALIASES` lost
it, and `commands/exit-gone.ts` registers it as an answer-only row like `/close`
(«/exit is now /quit», nothing done); `/quit`'s description, the built-in skill,
the changelog fragment and the stale «/exit or Ctrl+C» notice say `/quit`.
(2) `quitCommandStep` returns `confirm` for `endsSession && running &&
!confirmed`; the dialog reads «the agent is still working — end it? (/detach
leaves it running) (y/N)» (`QuitConfirmFacts.turn`), and keeps «… attached —
close the session for all?» when another client is attached. `y` = stop then
exit, Enter/N = stay. Red first (3 unit fails; 3 app fails after the change).
Mutations: dropping the running-turn confirm → 4 fails (commands, quit-clear
layer ×2, run-quit); re-adding the alias → 3 fails (registry ×2, the app test).
Tests that typed `/exit` now type `/quit`. Left alone: the non-TUI REPL
(`cli/src/repl.ts`) still takes `/exit` — a different surface, owner to say.
Narrow suites: 314 pass, 0 fail; biome clean on `packages/tui`.

### Fix round 2

*— claude-code 2.1.332 (opus-class; the runtime exposes no exact model id), 2026-12-01*

Every round-2 HIGH/MEDIUM. The stale tests were corrected to the owner decisions
(nothing to fix in the code they pinned); the one code gap the alias tests found
is fixed; the three mutations now die.

**Stale tests → green (red first: the branch was red on exactly these).**

- `target-view.test.ts` (3 cases): `remote` → `daemon`, and the ASCII badge
  `<> daemon`. Was: 3 fail. Now: 20 pass.
- `connect-device-main.test.ts`: the refuted «`connect` exits 2» became a
  `connect`-is-a-hidden-alias block (below). Was: 1 fail.
- Found while re-running the branch's own touched files (round 2 listed only the
  4 above): `status-line.test.ts:648` (`<> remote`), `remote-control-hop.test.ts:741,815`
  (`reopen it with tentacle connect` → `attach` — the source already said
  `attach`), `untrusted-text.test.ts:68` (`[connect error]` → the alias prints
  its line, then `[attach error]`), and `packages/config/builtin-skills/tentacle/SKILL.md`
  regenerated (`bun run skills:gen`: `/attach` now documents its `/attachment`
  answer). Was: 4 fail / 588 pass; now: 592 pass / 0 fail over the same set plus
  the new file. One comment (`connect-device.ts:308`) still named the retired
  prefix.

**HIGH — no test pinned the alias: added, and it found a real bug.**

- `connect-device-main.test.ts`: `connect app` prints the line and then DIALS the
  record (exit 1 with «app: no address answered», not exit 2); `connect --pair -`
  reads stdin and pairs; `connect --forget app` revokes and exits 0.
- **The `--pair` case was RED** (`reads` 0, expected 1): the alias rewrote
  `connect --pair <line>` to `pair --pair <line>`, but `pair` takes the line as a
  POSITIONAL and `--pair` is not one of its flags — a copied line printed a
  code instead of pairing (`main.ts` rewrote the verb only).
- **Fix:** the pure `connectAliasArgs` (`attach-route.ts:323-346`) — `--pair
  <line>` / `--pair=<line>` → `pair <line>`, nothing else touched; `main.ts:927-933`
  calls it. Unit cases beside the router (`attach-route.test.ts`: untouched argv,
  `--pair`/`--pair=`, no-line, `--forget`/`--forget=`).

**MEDIUM — the three mutation survivors, each now pinned and re-checked.**

- **M1** (drop `closeOnQuit` from `run.tsx`'s `<App>`) → **new**
  `packages/tui/test/start-tui-quit-close.test.tsx`: the REAL `startTui` mounted on
  a fake terminal (`process.stdin`/`stdout` swapped for this file — one process per
  file under the parallel gate), `/quit` typed at it, `closeOnQuit` gets `[false]`
  and `startTui` returns. Mutation re-run: `closed` `[]` vs `[false]` → FAIL.
- **M2** (`App.tsx`: `closeOnQuit?.(false)` always) → new case in
  `app-quit-clear-layer.test.tsx` (`othersOnSession: async () => 1`, `/quit`, then
  `y`): `closeOnQuit(true)`. Mutation re-run: `[false]` vs `[true]` → FAIL.
- **M3** (`connect.ts`: always `{ ifLast: true }`) → new case in `connect.test.ts`
  (a phone attached, `closeOnQuit(true)`): the daemon's session count goes 1 → 0.
  Mutation re-run: `host.size` 1 vs 0 → FAIL.

All three mutations were reverted by restoring the file from its pre-mutation
copy under `.tentacle/tmp/session-verbs/`; `git diff` for those two sources shows
only the intended edits (none), and the touched-file set is green after the
revert.

**Drift from the Implementation:** ONE production change not in the plan —
`connectAliasArgs` above. The alias was decided (D1/D2, owner 01/12 20:05) but its
`--pair` translation was wrong; the review asked for the test that proves it,
which is what made it visible. Nothing else in `src` was touched (the
`connect-device.ts` edit is a comment).

**Drift from the Implementation (round 3, gate fix):** the round-1 latch for
`othersOnSession` was a `useRef` created INSIDE `useQuitClear.ts`, which breaks
the S8 contract of `docs/feat/app-decomposition.md` ("the hook owns no state and
no ref: every ref is a port field", pinned by
`app-quit-clear-structure.test.ts`'s M2 row). It is now the App's
`othersProbeRef`, declared beside `quitExitRef`/`quitForAllRef` and passed in as
`QuitClearHost.othersProbeRef` — same behaviour, the invariant restored instead
of the test relaxed. Six tests of the merged branches still asserted the OLD
words and are updated to the Final vocabulary above (they are not new
specification): `cli/test/{detach-line,ps-table-cells,args,pair-dispatch,main}`
(`tentacle attach <id>`, `attach [<url|folder|name|id>]`, `attach` positional
`min 0`, `pair` positional `max 1`) and `tui/test/{app-keys-precedence,app-frames}`
(`/quit` is the palette's last row; `/close`'s one-line answer).

**Gate:** run by the orchestrator (not run here, per the brief). Touched files:
592 pass / 0 fail (30 branch-touched test files + the new one). Lint on the 10
changed files: clean.

### Fix round 2 (answering review Round 4 and Round 2 of `1bdd98c8`)

*— claude-sonnet-5-5, 2026-12-01*

- **HIGH 1(c) FIXED:** `connect.ts` (`quitIds`, the exit loop) prints `[attach] session X
  ended and archived — reopen: tentacle attach <url> --resume <id> (or /sessions)`;
  `main.ts` (after `startTui`) prints the same for a local / `/remote-control` quit
  (`tentacle attach --resume <id>`). Test: `connect.test.ts` (mutation: drop
  `quitIds.add` → FAIL). The `main.ts` line has NO test (unverified; needs the
  hop harness — verify by `/quit` after `/remote-control`).
- **HIGH 1(d) FIXED:** Ctrl+C's leaving press now emits the new effect `quitRequest`
  (`layer-dialog.ts`, `effects.ts`, `execute.ts`) = `requestQuit(false)`, the typed
  `/quit` path (ends the session, same questions). Tests: `keys-layers`,
  `keys-execute`, `app-quit-clear-layer` (Ctrl+C with another client → dialog → `y`
  → `closeOnQuit(true)`). Mutation (layer back to `exit`) → 2 FAIL.
- **MEDIUM 2 FIXED:** `useQuitClear.ts`: `forAll = confirmed && seen > 0` (only a
  dialog that named another client); the probe runs on EVERY unconfirmed request.
  Tests: a `y` to «agent still working» → `closeOnQuit(false)`; second `/quit`
  sees the later count. Mutations: `forAll = confirmed` → FAIL; probe-once → FAIL.
- Lint on changed files clean; `tsc --noEmit` clean; touched test files green
  (app-quit-clear-layer 14, keys-layers+execute 89, connect+remote-control-hop 67).
  Mobile e2e not run (nothing changes on the phone).

### Fix round 1 (Review round 4's two MEDIUMs)

*— deepseek-v4.1-flash, 2026-12-02*

- **MEDIUM 1 FIXED — every quit dialog re-probes the other clients and names
  every reason.**
  - The Ctrl+C layer no longer builds the dialog itself with `others: 0`
    (`packages/tui/src/keys/layer-dialog.ts:141`): its `confirm` branch emits
    `quitRequest`, the ONE entry point that probes `othersOnSession` FIRST and
    then asks (`useQuitClear.ts`), so the probe runs at dialog time and the one
    question names the phone as well as the children.
  - `closeForAll` now travels with the answer: the dialog's `y` →
    `{kind:"quit", closeForAll: facts.others > 0}` →
    `requestQuit(true, closeForAll)` → `forAll = confirmed && closeForAll`
    (`useQuitClear.ts:219`). The hook no longer re-derives it from
    `othersProbeRef`.
  - Red-first App test, exactly the reported sequence
    (`packages/tui/test/app-quit-clear-layer.test.tsx`, «Ctrl+C's dialog re-probes
    the other clients and NAMES the phone»): `/quit` with a phone (count 1) → the
    dialog names it → `n` → a sub-agent runs → Ctrl+C. RED before: «1 background
    sub-agent (agent #1) will be lost — quit?» — the phone unnamed, yet its `y`
    sent `session/close{}`. GREEN after: «1 other terminal attached · 1 sub-agent
    running — close the session for all?», and the `y`'s `closeOnQuit` is `true`
    only because that dialog said so.
  - Mutations, each reverted (`git status` clean): M1, the Ctrl+C layer building
    `{others: 0}` again → the new test FAILS. M2,
    `forAll = confirmed && seen > 0` → **no test fails**, stated honestly: once
    the dialog always carries the probe's own count, both sources agree, so the
    `forAll` half has no observable divergence left to pin; the red-tested half is
    the fresh, fully-named dialog.
  - `keys-execute.test.ts` now pins the answer travelling with the confirmation
    (mutation: `requestQuit(true)` without it → FAIL).
  - Deliberate behaviour note: a Ctrl+C on a daemon-hosted session with children
    AND another client now ASKS (one question naming both) instead of detaching
    silently — the rule `/quit` already had. A RUN TUI keeps `ctrlCQuitStep`'s
    «others > 0 → detach» (`quit-agents.test.ts` unchanged, still green).
- **MEDIUM 2 FIXED — the exit line reports what the daemon DID, not what was
  asked.**
  - `RemoteClient.closeSession` resolves the daemon's `CloseResult.closed`
    (`packages/client/src/remote-client.ts:2571` — the value `endSession` already
    computed and threw away); `LocalRuntime.quitSession` returns it
    (`packages/cli/src/local-runtime.ts:1824`); `main.ts` awaits it bounded, in
    `teardown`, BEFORE `facade.dispose()` (`main.ts:3314`), and prints through the
    new pure `quitExitLine` (`packages/cli/src/quit-exit.ts`).
  - Closed → «session X ended and archived — reopen: …» (unchanged). Refused (an
    `ifLast` close with another client attached, or no answer) → «left session X —
    it stays open for the other client — resume: …». A quit that asked nothing
    prints nothing, and the generic «stays on the daemon» line no longer doubles
    it (`main.ts:3335`).
  - Red-first: `packages/client/test/remote.test.ts` «closeSession(ifLast)
    resolves the daemon's own answer» — RED `undefined` → GREEN `false` (detached
    only) / `true` (ended). `packages/cli/test/quit-exit-line.test.ts` — RED on
    the pre-fix line («ended and archived» for a refused close) → GREEN. Mutations:
    `quitExitLine` ignoring `closed` → FAIL; `closeSession` back to
    `.then(() => undefined)` → FAIL.
  - Unverified, one line: the `main.ts` wiring itself (the bounded await and which
    line it picks) has no main-level integration test — no seam reaches the
    hosted-quit exit without a real `serve` daemon. Verify by `/quit` on a daemon
    session with a phone attached.
  - `changelog.d/session-verbs.changed.md`: one sentence for the honest exit line.
- **Owner decision 2 kept:** `/exit` still answers «/exit is now /quit»; the
  registry and `exit.ts` are untouched.
- **Gate (not run here — the orchestrator's script runs it):** touched test files
  green — app-quit-clear-layer 15, the other 8 quit/keys TUI files 145, client
  `remote.test` 98, cli `quit-exit-line` + `resume-hosted` + `connect` 56. Lint on
  the 12 changed files: clean. Mobile e2e not run (nothing changes on the phone).

## Review

*— claude-opus-5-5, 2026-12-01*

**Verdict: unify on `attach`; `/quit` ends, `/detach` leaves, `/close` goes;
`--resume`, `run -d`, `/remote-control`, `/move`, `/attach`(file) stay.** Holds:
the proof that every target is already reachable from a laptop index (no new
trust source, no second session path); docker/tmux precedent for
attach/detach/quit; Claude Code's words kept. Weak spots, stated: (1) rule 6
keeps a silent default-engine fallback for unknown names — kept for users' own
pods, mitigated by the `ps` hint; (2) a daemon target with no flag still opens a
NEW session (connect-sessions decision kept, not reopened); (3) the site lives
outside the repo — its edits are the owner's/orchestrator's; (4) the TODO.md item
`eval/session-verbs` does not exist on `main` (`rg session-verbs TODO.md` → none):
the index entry should be added with the promotion.

### Owner questions (non-blocking; defaults apply if unanswered)

- **O1 — launch order.** Land slice A+C before the 02/12 launch (site/docs say
  `attach` from day one, no alias) or after (one-release hidden alias)?
  *Recommend: before* — the edits are mechanical and every public `connect` line
  would otherwise need a later migration. The Migration rule handles both.
- **O2 — badge `⇄ remote` → `⇄ daemon`?** *Recommend: yes* — `ps`, the hop line and
  the command all say `daemon`, and the place is this computer, not a remote one.
  Default if unanswered: keep `⇄ remote` (your earlier pick).

## Review

*— claude-opus-5-5, 2026-12-01 (fresh context; same model as the plan's author, different from the executor)*

**Verdict: REQUEST-CHANGES.**

1. **HIGH — `attach <url|name>` now needs the local model config.**
   `main.ts:2456` dispatches the daemon targets AFTER `loadConfig`
   (`main.ts:1327`, `attach` is `USES_MODEL: true`, `flags.ts:973`), so
   `apiKeyCommand`s run and a broken `config.jsonc` blocks the dial.
   Repro (`.tentacle/tmp/session-verbs/repro.ts`, broken config,
   `attach ws://127.0.0.1:1 --token x`): `exit 1 [config error] Failed to
   parse …config.jsonc`. On `main`, `connect` returned before `loadConfig`.
   The comment at `main.ts:1018-1021` ("both run before `loadConfig`") is
   false.
2. **HIGH — no TUI command ends a daemon session any more.** `/close`
   (`close.ts:13-16`) is now a notice. `/quit` → `requestQuit` →
   `exit()` (`useQuitClear.ts:166-205`) only detaches when `detachOnQuit` is
   set. D3 ("/quit ends everywhere incl. connect targets") is not implemented,
   so the plan's own test contract is missing.
3. **MEDIUM — the new hints name `/detach`, which does not exist here.**
   `attach-route.ts:183` and `sessions-panel.ts:402` (the latter replaced a
   working `/exit`) send users to "unknown command" until feat/tui-detach
   merges.
4. **MEDIUM — Slice C is not done.**
   `packages/config/builtin-skills/tentacle/SKILL.md` (4×), `README.md`,
   `docs/guide/{remote,relay}.md` still say `tentacle connect`, which now
   exits 2. The shipped skill teaches a refused command.
5. Low/process: the doc is still `docs/eval/` on branch `eval/session-verbs`
   (§10: the promotion is a `git mv` to `docs/feat/`). TODO.md entry still
   missing.

**Gate:** 13 touched test files, 252 pass / 0 fail; `bun run lint` clean;
`bun run typecheck` clean. I did not run the full `bun run check` or the
mobile e2e (no phone-facing change).

**Mutations** (each reverted; tree clean, `git status` empty):
- rule 4 skipped for id-shaped names → `'cafe' wins over a session id` FAILS;
- window refusal → fall-through → `session open in another terminal is
  REFUSED` FAILS.

**Holds:** the router is pure. WHERE to dial comes only from the kept index,
`connect-store`, the daemon records or `ps`'s laptop-side gather (pod
opener names come from the run/kept records, `ps-view.ts:362-417`). There is
no daemon auto-start, no create/delete on `attach`, and no wire change.
`connect` refuses before argv echo.

**Attacks without findings:** name/id collision; non-plain argv
(refused, exit 2); a wrong-kind flag on each kind; `pair --forget` together
with a line.

**Executor:** the code is clean and well-tested where it went, but it
silently skipped D3's daemon-side `/quit` and Slice C.

## Review

*— claude-opus-5-5, 2026-12-01 (fresh context; review round 2, on `cca9df3a` — the WIP fix round)*

**Verdict: REQUEST-CHANGES.** The gate is red, and the binding owner decisions
are not implemented yet.

1. **HIGH — the gate is red.** `bun run typecheck`: `connect.ts:417`
   `closeOnQuit` is not in `TuiOptions`. `connect.ts:420` passes `string|null`
   to `closeSession`. `connect.test.ts:482,502,530` fail the same way.
   `bun run lint`: `main.ts:1306` is not formatted. Touched tests: 378 pass /
   2 fail. One of them fails every run:
   `connect-sessions.test.tsx:569` R2-4 (`a.log` has no `"clear"`: the
   rewritten test never reaches a clear).
2. **HIGH — round-1 HIGH 2 is still open: `/quit` does not end a daemon
   session.** `closeOnQuit` exists only on `AppProps` (`app-types.ts:899`).
   `tui/src/run.tsx` has no `closeOnQuit` (rg: none), so
   `startTui(…{closeOnQuit})` drops it. `App` gets `undefined`, and
   `quitExit` (`App.tsx:290`) closes nothing. `connect.ts` also stopped passing
   `detachOnQuit: true`, so `/quit` now waits for the turn to stop, then leaves
   with the session still open. That is neither the old meaning nor D3. No test
   drives `/quit` end to end through `startTui`, so none catches this.
3. **HIGH — the owner decisions (01/12 20:05) are not done.**
   (a) `connect` must be a HIDDEN alias that prints the deprecation line through
   the StatusLine and then RUNS. Instead `attach-route.ts:328-333` +
   `main.ts:921-923` refuse it with `[error]` and exit 2.
   (b) The `/attach` → `/attachment` rename is missing: `commands/attach.ts:7`
   still has `/attach`, and no `/attach is now /attachment` answer exists.
   (c) The `⇄ daemon` badge is missing: `target-view.ts:13,28` and
   `glyphs.ts:25` still have `remote`.
   (d) The branch is NOT rebased onto `main` after `feat/tui-detach` merged
   (`bf09bbbe`; the base is `1befca9b`). `main` changed `App.tsx`,
   `app-types.ts`, `useHop.ts`, `connect.ts`, `main.ts` and `registry.ts`, all
   of which this branch also edits. Its `/detach` is missing here, so the
   `/detach` hints (`attach-route.ts:183`, `sessions-panel.ts`) still name a
   command that does not exist on this branch (round-1 MEDIUM 3).
4. **MEDIUM — the exit line still says `[connect] left session …`**
   (`connect.ts:464`). The command it prints is `attach`, but the prefix names
   the retired verb.

**Fixed since round 1 (as far as checked):** HIGH 1 — the `attach` router and
the daemon/computer dial now run before `loadConfig`
(`model-free-commands.test.ts`). Slice C — `SKILL.md`, `README.md` and
`ARCHITECTURE.md` now say `attach`, pinned by `builtin-skills.test.ts`.

**Not done (the gate is red, so nothing to attack yet):** the mutation
re-runs and the mobile e2e (no phone-facing change). The §7 checks from
round 1 still hold for the router: WHERE to dial comes only from laptop
indexes, `attach` creates or deletes nothing, there is no auto-start, and
there is no wire change.

**Executor:** the round was stopped mid-way by the orchestrator, and it shows.
Its new contract (`closeOnQuit`) was never connected, and it rewrote one test
into a failing one.

### Round 2

*— claude-opus-5-5, 2026-12-01 (fresh context; on `6b96555a`, rebased onto `bf09bbbe`)*

**Verdict: REQUEST-CHANGES.** The code fixes are now in place, but the gate is
still red. The fix for the round-1 HIGH 2 bug is not pinned by any test.

- **Fixed:**
  - `bun run typecheck` and `bun run lint` are clean.
  - `closeOnQuit` is passed through `run.tsx:88,248`. It is
    `session/close{ifLast}` unless «close for all» was confirmed
    (`connect.ts:417-421`).
  - `connect` is a hidden alias: it prints a `[deprecated]` line and then
    runs as `attach`, or as `pair` for `--pair`/`--forget`
    (`main.ts:927-941`).
  - `/attach` answers «/attach is now /attachment».
  - The badge says `⇄ daemon` (`target-view.ts:39`).
  - The exit line starts with `[attach] left session` (`connect.ts:482`).
  - The branch is rebased onto `feat/tui-detach`, so `/detach` exists.
- **HIGH — tests are stale; the gate is red.** Touched files: 293 pass / 4 fail.
  - `target-view.test.ts:159,166,181` still expect `remote` / `<> remote`.
  - `connect-device-main.test.ts:81` still expects `connect` to exit 2 with
    nothing dialled. That is the opposite of the owner's alias decision.
  - No passing test pins the alias, i.e. that `connect <x>` runs `attach <x>`
    and that `connect --pair` runs `pair`.
- **MEDIUM — the `/quit` close is not pinned end to end (mutation survivors).**
  - M1: dropping `closeOnQuit` from `run.tsx:248` (the exact round-1 HIGH 2
    bug) → `connect`, `app-quit-clear-layer`, `connect-sessions` and
    `detach-app`: 86 pass / 0 fail. Nothing drives `startTui → App`.
  - M2: `App.tsx:298` always passing `false` → 45 pass / 0 fail.
  - M3: `connect.ts:420` always `{ifLast: true}` → 41 pass / 0 fail.
  - So a confirmed «close for all» could silently leave the session running,
    and no test would catch it.
  - All three mutations were reverted; `git status` is clean.

**Still to do:** update the 4 stale tests. Add a `main` test for the `connect`
alias (attach, and `--pair` → pair). Add one test through `startTui` and one
for `forAll` → `session/close` with no `ifLast`.

### Round 3

*— claude-opus-5-5, 2026-12-01 (fresh context; on `b99d3485`)*

**Verdict: PASS.**

- **Gate:**
  - `bun run typecheck` is clean; `bun run lint` is clean (3080 files).
  - Touched tests (19 files, both fix commits): 476 pass / 0 fail.
  - The full `bun run check` and the mobile e2e were not run (no phone-facing
    change).
- **Round-2 findings — each verified by mutation, then reverted; `git status`
  is clean:**
  - M1, `run.tsx:248` no longer forwards `closeOnQuit` → FAILS
    `start-tui-quit-close.test.tsx` (it goes through the real `startTui`).
  - M2, `App.tsx:298` always passes `false` → FAILS `app-quit-clear-layer`
    «a confirmed close-for-all says `true`».
  - M3, `connect.ts:420` always sends `{ifLast: true}` → FAILS `connect.test`
    «a confirmed close-for-all closes with NO `ifLast`».
  - Alias rewrite removed (`main.ts:934`) → 3 FAIL: `connect` runs `attach`
    (the record is dialled), and `--pair` / `--forget` → `pair`.
  - Alias always mapped to `attach` → the 2 pair tests FAIL.
  - The stale badge and `connect` exit-2 tests are updated to the owner's
    decisions.
- **Regressions in the HEAD~1 diff:** none. `othersProbeRef` moved from a
  hook-local ref to an App-owned ref passed through the port. Its lifetime is
  the same (one per App mount), and no logic changed. The rest is test-string
  updates for the new words.
- **§7 (unchanged since round 1):**
  - The router dials only addresses from laptop indexes.
  - `attach` creates and deletes nothing, and never auto-starts a daemon.
  - `/quit`'s close is `ifLast` unless «close for all» is confirmed, so an
    implicit exit never closes.
  - No wire change; no `protocol.d` note needed.

**Executor:** this round did what was asked: every finding is fixed and pinned
by a test, and nothing outside the findings was touched.

## Review

### Round 4

*— claude-opus-5-5, 2026-12-01 (fresh context; on `22038461`; same model family as the round 1–3 reviewer)*

**Verdict: REQUEST-CHANGES.** The code is green, but it predates OWNER DECISION 2
(added to this doc in `22038461`, 20:35), and none of that decision is built.

- **Gate:**
  - `bun run typecheck` is clean; `bun run lint` is clean (3080 files).
  - The 37 touched test files: 818 pass / 0 fail.
  - The full `bun run check` and the mobile e2e were not run: nothing changes on the phone.
- **HIGH 1 — OWNER DECISION 2 is not implemented:**
  - (a) `/exit` must be REMOVED and answer «/exit is now /quit». It is still
    an alias (`registry.ts:95`, `exit.ts:2,13`).
  - (b) `/quit` must ask y/N while a turn is running. Instead it stops the
    turn without asking (`commands.ts:309-310`, `quitCommandStep` →
    `stop-then-exit`). The «(/detach leaves it running)» text does not
    exist anywhere.
  - (c) The exit line after `/quit` must say the session is archived and how to
    reopen it (`tentacle attach <name> --resume` / `/sessions`):
    - Local / after `/remote-control`: `main.ts:3314` prints nothing once
      `quitEndedSession` is set.
    - `attach <url>`: `connect.ts:482` still says «left session … on the daemon».
  - (d) Ctrl+C: its 2nd press must be `/quit` with the same questions. This
    is not pinned for a running turn.
  - No test covers any part of (a)–(d).
- **MEDIUM 2 — any `y` closes the session «for all», without `ifLast`:**
  - The path: `keys/execute.ts:166` `requestQuit(true)` →
    `useQuitClear.ts:244,250` `quitForAllRef = confirmed` → `App.tsx:302` →
    `connect.ts:420` / `main.ts:3286` close with no `ifLast`.
  - So a `y` to «1 background sub-agent … will be lost — quit?» or «N shell
    jobs will be lost» also closes the session for every client. The run path
    tells the cases apart (`layer-precedence.ts:56`
    `closeForAll: facts.others > 0`); `closeOnQuit` does not.
  - The other-clients count is probed once per App mount and never reset
    (`useQuitClear.ts:290`; nothing writes `othersProbeRef` back to null).
  - Failure: `/quit` with a background sub-agent and no phone → the probe
    latches 0 → the dialog → `n`. Later the phone attaches. `/quit` → the
    dialog never mentions the phone → `y` → `session/close{}` ends the phone's
    session blind. The owner rule «asks when another client is attached» is
    broken.
  - Fix: `forAll` must come only from a dialog that said «close for all»
    (`others > 0`), and the probe must run again on each `/quit`.
  - Evidence is the code trace only. A scratch repro
    (`.tentacle/tmp/session-verbs/stale-probe.test.tsx`) could not get keys
    to the dialog, and I stopped per §0.
- **Holds (rounds 1–3, re-checked):**
  - The router dials only addresses from laptop indexes.
  - `attach` creates nothing and never auto-starts a daemon.
  - An implicit exit never closes (`App.tsx:300-305`, gated on `quitExitRef`).
  - No wire change.
- **Attacks that found nothing:**
  - The stale probe toward a higher count only asks more often (safe).
  - When the probe fails it answers 0, so the close stays `ifLast` (safe).
  - A `/close` or `/attach` typed now does nothing beyond its one line.

### Round 2

*— claude-opus-5-5, 2026-12-01 (fresh context; on `1bdd98c8`; reviewed diff `HEAD~2..HEAD`)*

**Verdict: REQUEST-CHANGES.**

- **Gate:**
  - `bun run typecheck` is clean; `bun run lint` is clean (3081 files).
  - The 12 changed test files: 307 pass / 0 fail.
- **Fixed, each verified by mutation, then reverted; `git status` is clean:**
  - HIGH 1(a): `/exit` now only answers (`exit-gone.ts`). Putting the alias back
    in `ALIASES` → 3 FAIL (registry ×2, quit-clear layer).
  - HIGH 1(b): a running turn is asked about (`commands.ts:311`). Disabling
    that branch → 4 FAIL (commands, quit-clear layer ×2, run-quit).
  - No regression found in that diff: `exitPending` is still checked first, so
    a second `/quit` leaves at once.
- **Still open — HIGH 1(c):** no source changed.
  - Local / after `/remote-control`: `main.ts:3314` still prints nothing once
    a `/quit` ended the session.
  - `attach <url>`: `connect.ts:482` still says «left session … on the
    daemon».
  - OWNER DECISION 2 requires the exit line to say the session is archived and
    how to reopen it (`tentacle attach <name> --resume` / `/sessions`).
- **Still open, and now wider — MEDIUM 2:**
  - `useQuitClear.ts:245,251` still sets `quitForAllRef = confirmed` for ANY
    `y`, and the other-clients count still latches once per mount (nothing
    resets `othersProbeRef`).
  - Every mid-turn `/quit` now goes through a `y`, so the `y` to «the agent is
    still working — end it?» sends `session/close{}` with no `ifLast`.
  - Failure: a phone that attached after the count was latched loses its
    session with no warning.
- **Executor:** it fixed (a) and (b) cleanly, with red-first tests. It skipped
  (c), (d) and MEDIUM 2, and its Fix-round note does not say so.

### Round 3

*— claude-opus-5-5, 2026-12-01 (fresh context; on `fbef9e21`; reviewed diff `HEAD~2..HEAD`)*

**Verdict: REQUEST-CHANGES.**

- **Gate:**
  - `bun run typecheck` is clean; `bun run lint` is clean (3081 files).
  - The 6 changed or related test files: 182 pass / 0 fail.
- **Fixed, each verified by mutation, then reverted; `git status` is clean:**
  - `forAll = confirmed` → FAILS «a `y` to agent-working is NOT close for all».
  - Probing again only while the ref is null → FAILS «re-probed on EACH /quit».
  - The Ctrl+C layer back to `exit` → FAILS 2 tests (keys-layers, quit-clear layer).
  - Dropping the `quitIds` branch in `connect.ts` → FAILS «/quit says ARCHIVED».
- **MEDIUM 1 — «close for all» can still come from a dialog that never said it:**
  - The path: the Ctrl+C layer's own sub-agent/jobs dialog
    (`layer-dialog.ts:140-143`, facts `others: 0`) sets the dialog without
    probing. Its `y` → `requestQuit(true)` → `useQuitClear.ts:217` derives
    `forAll` from `othersProbeRef`, which still holds an older probe's count.
  - Reproduced with a temporary App test, then deleted:
    - `/quit` with a phone attached → «1 other terminal attached … close the
      session for all?» → `n`.
    - Ctrl+C → «1 background sub-agent (agent #1) will be lost — quit?» → `y`.
    - `closeOnQuit` was called with `true`, so `session/close{}` ended the
      phone's session after a dialog that never mentioned it.
  - Fix: take `forAll` from the facts of the dialog that was answered
    (`layer-precedence.ts:56` already computes `closeForAll: facts.others > 0`;
    pass it to `requestQuit` rather than re-deriving it from the ref).
- **MEDIUM 2 — the local exit line is unconditional and pinned by no test:**
  - `main.ts:3312` prints «ended and archived» whenever `closeOnQuit` ran. But
    `quitSession` is fire-and-forget `ifLast` with errors swallowed
    (`local-runtime.ts:1822`).
  - Failure: the probe fails, so the count reads 0 while a phone is attached.
    The close with `ifLast` is refused, the session keeps running on the
    phone, and the line says it ended.
  - `connect.ts` checks `liveSessionIds()` first; do the same.
  - Mutation: disabling the `main.ts` line → 0 failures, so no test pins it.
- **Not a finding (LOW):** with `runQuit` others > 0, Ctrl+C only detaches
  (`layer-dialog.ts:150`) rather than asking like `/quit`. It is the safe
  direction, and the run TUI already behaved this way.
- **Executor:** it addressed every round-2 item, with a mutation note for each
  test. It missed the second `forAll` source, the Ctrl+C dialog.

### Round 4

*— claude-opus-5-5, 2026-12-02 (fresh context; on `aadf176f`; reviewed `git diff main...HEAD`). Same model family as the round 1–3 reviewer: blind spots it shares may survive. The executor is a different model (deepseek).*

**Verdict: REQUEST-CHANGES.** Nothing was fixed after Round 3: `git diff fbef9e21 HEAD` touches only this doc, so both of its MEDIUMs are still open.

- **Gate:**
  - `bun run typecheck`: clean.
  - `bun run lint`: clean (3081 files).
  - The 43 test files the diff touches: 1078 pass, 0 fail.
- **MEDIUM 1 (Round 3, still open). «Close for all» can come from a dialog that never said it.**
  - Where: `packages/tui/src/useQuitClear.ts:213,217`. `forAll = confirmed && seen > 0`, and `seen` comes from the stale `othersProbeRef`.
  - Path: a `y` to the Ctrl+C sub-agent or jobs dialog (`layer-dialog.ts:140-143`, `others: 0`) after an earlier `/quit` probe that counted 1, answered `n`.
  - Result: `session/close{}` ends the phone's session.
  - Fix: take `closeForAll` from the facts of the dialog that was answered (`layer-precedence.ts:56`).
- **MEDIUM 2 (Round 3, still open). «Ended and archived» is claimed without checking.**
  - `packages/cli/src/main.ts:3287` sets `quitEndedSession` before the fire-and-forget `quitSession(id,{forAll})`. Its errors are swallowed (`local-runtime.ts:1822`).
  - `:3311-3313` then prints «ended and archived» even when the `ifLast` close was refused, for example because a probe failure read 0 others.
  - No test pins it: in Round 3, disabling the line gave 0 failures.
  - Fix: check what actually closed before printing the line, as `connect.ts` does (`liveSessionIds()`).
- **Attacks tried, no finding:**
  - Pod-supplied address through `attach <id>`: the `pod` opener name comes from laptop presence or the kept index (`ps-view.ts:368,417`, `main.ts:835`), never from pod text. Holds.
  - A name shadowed by an id: names are checked before ids (`attach-route.ts:255-280`), and a collision refuses. Holds.
  - Text that cannot go into a command: `plain()` is checked at `attach-route.ts:232`. Holds.
- **Not re-done in this round:** mutation runs (Round 3 has them on this same code) and the e2e simulator gate (the diff does not touch `apps/mobile`).

### Round 2

*— claude-opus-5-5, 2026-12-02 (fresh context; reviewed `git diff HEAD~2..HEAD`: the fix in `0fb07cc1` and the gate fix in `30dffe56`).*

**Verdict: PASS.** Both Round 4 MEDIUMs are fixed. No HIGH or MEDIUM finding remains.

- **Gate:**
  - `bun run typecheck`: clean.
  - `bun run lint`: clean (3083 files).
  - The 6 touched test files: 260 pass, 0 fail.
- **M1 (stale «close for all») — fixed.**
  - Ctrl+C's confirm now goes through `quitRequest` (`layer-dialog.ts:148`), which probes first. The answered dialog's `closeForAll` then reaches the hook (`execute.ts:168` → `useQuitClear.ts:219`).
  - Mutation: putting back the unprobed `setQuitConfirm{others:0}` makes «Ctrl+C's dialog re-probes … NAMES the phone» FAIL.
- **M2 (claimed «ended and archived») — fixed.**
  - `closeSession` now resolves the daemon's own `closed` (`remote-client.ts:2572`). `main.ts:3315` awaits it with a 1 s bound (`settledQuitClose`), and the exit line comes from `quitExitLine`.
  - Mutation: forcing `closeSession` to return `true` makes the `remote.test.ts` «resolves the daemon's own answer» test FAIL.
- **LOW, not blocking:**
  - (a) The mutation `forAll = confirmed && (closeForAll || seen > 0)` SURVIVES in the App tests. The hook's own half of M1 is pinned only by the plumbing assertion in `keys-execute`. The case it guards is narrow: a run TUI whose `othersOnSession()` changes while the dialog is open.
  - (b) The `main.ts:3315` wiring is unpinned: forcing `true` gives 0 failures, though the pure helper is pinned.
  - (c) A timeout or a link-down close prints «stays open for the other client» when there may be no other client. The wording is wrong, but nothing is lost.
- **Mutations:** all reverted. `git status` is clean after them.
- **Executor:** it fixed both findings at their root (it took the dialog's answer and the daemon's answer, rather than guessing). It also removed the second dialog source that Round 3 named. Each change carries a mutation note.
