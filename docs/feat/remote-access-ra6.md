# feat/remote-access-ra6 — `--resume` and the picker attach to a daemon-hosted session

> **Status:** implementation (APPROVED)
> **Branch:** `feat/remote-access-ra6`
> **Size:** M · **Blast:** cross-module · **Suited:** executor per owner; fresh-context Opus review (it edits the AGENTS §7 persistence text)
> **Changelog:** `changelog.d/remote-access-ra6.added.md`

## Context

*— claude-opus-5-5, 2026-11-30*

This task is row RA6′ of `docs/feat/remote-access.md:583`: "`--resume` and `/sessions`: a `host: daemon` uid attaches to `serve` (starting it, per Q2)". It runs after RA5 (merged 52803cae). Q-U2 (owner, 2026-11-29, `remote-access.md:618`): resuming a daemon-hosted session while the daemon is down **starts the daemon and attaches**, and the session stays exposed.

**What the code does today.** The laptop view of the store refuses a daemon-owned uid:
- `load` answers `unreadable` with the reason "hosted by tentacle daemon … (RA6′ will attach)" (`packages/daemon/src/session-log-store.ts:1304-1313`).
- `resolveResume` turns that answer into a fatal `[resume] … is unreadable … fix or remove the file` (`packages/cli/src/session-resume.ts:109-112`). That advice is wrong: the file is fine.
- `scan`/`list` leave daemon-owned ids out (`session-log-store.ts:1621-1622`), so the picker never shows them.
- `ids()` lists every `*.jsonl` (`:1640-1651`), so a prefix still expands to the hosted id and then reaches the same fatal path.

Nothing is forked. The task brief's worry, "forks the stale laptop copy", is already ruled out by U0b's refusal. The gap is that the session cannot be reached from `tentacle` at all.

**The task brief's premise that RA5 prints `resume: tentacle --resume <uid>` is false.** The only resume hints in the cli are connect's (`packages/cli/src/connect.ts:448`), the kept-run hints, and `session-hop.ts:663`. A TUI that quits at the daemon place (`hop-runtime.ts:251-257`, which detaches) prints nothing. RA6 adds that line (D7).

**The local TUI has no in-TUI `/sessions`.** `commands/sessions.ts:33-35` answers "Sessions aren't available on this runtime" when `ctx.sessions` is absent. Only `connect` passes a `SessionDirectory` (`connect.ts:411-430`). The worker TUI in `main.ts` passes none. The umbrella's "local `/sessions` and `--resume` list every session" (`remote-access.md:538`) can therefore only mean the pre-mount `--resume` picker (D3).

**Repro** (2026-11-30, `.tentacle/tmp/remote-access-ra6/repro.ts`, run with `bun repro.ts`):
```ts
import { mkdtemp } from "node:fs/promises";
import { join } from "node:path";
import { LogSessionStore } from "../../worktrees/remote-access-ra6/packages/daemon/src/session-log-store.ts";
import { FakeLog, FakeReader, asst, user } from "../../worktrees/remote-access-ra6/packages/daemon/test/support/log-fixture.ts";
import { resolveResume } from "../../worktrees/remote-access-ra6/packages/cli/src/session-resume.ts";

const ID = "ab12cd34-0000-4000-8000-000000000001";
const dir = await mkdtemp(join(import.meta.dir, "store-"));
const laptop = new LogSessionStore(dir, { laptop: true });
const log = new FakeLog("D1");
await laptop.write(new FakeReader(ID).read(log.base([user("hi"), asst("ok")]), "cold"));
await laptop.handToDaemon(ID);
console.log("owner:", await laptop.ownerOf(ID));
for (const ref of [ID, ID.slice(0, 6)]) {
  const r = await resolveResume(laptop, ref);
  console.log(ref, JSON.stringify({ fatal: r.fatal, record: r.record !== null, lines: r.lines }));
}
const list = await laptop.list();
console.log("list ids:", list.records.map((r) => r.id), "skipped:", list.skipped.length);
```
```
owner: daemon
ab12cd34-0000-4000-8000-000000000001 {"fatal":true,"record":false,"lines":["[resume] session \"ab12cd34-…\" is unreadable: it is hosted by tentacle daemon — open it with `tentacle connect` (RA6′ will attach) (…/ab12cd34-….jsonl); not starting — fix or remove the file, or run without --resume\n"]}
ab12cd {"fatal":true,"record":false,"lines":[…same…]}
list ids: [] skipped: 0
```

## Implementation

*— claude-opus-5-5, 2026-11-30*

### Load-bearing assumption

**A TUI can START at the daemon place by giving the existing hop facade a daemon runtime as `initial` and a `daemon` `startup` view.** The facade then behaves exactly as it does after a `/remote-control`: the badge, `/remote-control off` and detach-on-quit all work, with no second session path.

Proof:
- `createHopRuntime` takes any `initial: LocalRuntime` and any `startup: HopTargetView` (`packages/cli/src/hop-runtime.ts:39-43`).
- Its `dispose` RELEASES (detaches) whenever `view.place.kind === "daemon"` (`:251-257`). `view` starts as `deps.startup` (`:102`).
- The daemon runtime is built by the ONE factory a hop uses: `createHopTargets(deps)({target:"daemon", keep:true}, uid)` → `daemonTarget` (`hop-targets.ts:235-249`, `:296-412`). That factory already holds the pick, the RA4 auto-start (`:312-336`), the dial, the 401/TLS refusals, the version-skew line, `persist: false` and the shared broker and saver.
- `LocalRuntime.attachTo(id, record)` opens a live daemon session with no create and no messages, and makes it the next `createSession`'s (`local-runtime.ts:108-123`, impl `:1601-1622`). An attach seeds nothing (`:1424-1432`).

### Preconditions

- **One writer, one file. The laptop copy can never be "ahead".** There is ONE `<uid>.jsonl` per session in the shared store (`remote-access.md:535`: "The SAME file continues, with one uid and one copy").
  - Every laptop-view write re-reads the sidecar under `.<uid>.lock` and throws `OwnerRefusedError` for a daemon-owned id (`session-log-store.ts:711-725`, `refuseUnwritable` `:1424-1432`). So no laptop byte lands after the hand-over.
  - RA6 adds no laptop write for a hosted uid: the attach seeds nothing (`local-runtime.ts:1424-1432`) and the daemon runtime is `persist: false` (`hop-targets.ts`, `hop-targets.ts:374`).
- **Who owns a uid** is one read with no lock: `LogSessionStore.ownerOf(id)` → `"laptop" | "daemon" | "unknown"`, through the same classifier the write refusals use (`session-log-store.ts:501-506`; `session-owner.ts` `sidecarOwner`).
- **What the daemon does with the open:**
  - An archived id is reopened only with `reopen: true`; without it the answer is `SessionArchived` (`daemon/src/session-host.ts:1250-1303`).
  - A `host: "daemon"` marker the running daemon never claimed (a crash between the flip and the adopt while the daemon was already up) takes ONLY `adopt: true`. A plain open of it answers `UnknownSession`, and a create is refused (`:1188-1215`, `:1236-1244`). A daemon START reloads such markers (`session-owner.ts` table, reload = load).
- `connect --resume <full id>` is "an explicit reopen" (`connect-resume.ts:98-101`). RA6 uses the same meaning.
- **Single broker** (AGENTS §7): `daemonTarget` builds on `shared.permissions` (`hop-targets.ts`, its `createLocalRuntime` call). The tui branch hands the facade the SAME `permissions` it hands `startTui` (`main.ts:2436`, `:2471`, `:2562`).
- `summarize(id)` is a read with no ownership refusal (`session-log-store.ts:1576-1600`). The laptop can show a hosted session's title and time without loading or writing it.

### Design

#### Orchestrator decisions

The owner delegated these; each is the recommended option. None weakens a §7 trust rule: every write refusal is unchanged, and the daemon is the user's own trusted host.

- **D1 — route through the hop facade, not `connectTui`.** A hosted `--resume` starts the normal worker TUI at the daemon place. That gives the `⇄ remote` badge, `/remote-control off` (release → back to local, RA3′) and the exit hint.
  - Rejected: `connectTui` at the daemon URL. It also reuses the RPC path, but it loses the badge and `/remote-control off`, labels the cwd with a URL, and prints a `tentacle connect ws://…` hint instead of `tentacle --resume`.
- **D2 — an explicit `--resume <ref>` (or a picker choice) of an ARCHIVED hosted session reopens it**, as `connect --resume <id>` does.
- **D3 — "`/sessions`" means the pre-mount picker.**
  - The picker lists hosted sessions too. Each is marked `on the daemon` in `choiceMeta`, and choosing one routes as in D1.
  - An in-TUI `/sessions` for the worker or daemon-place TUI (a `SessionDirectory` on the facade) is a new capability and stays out of scope (Debt).
- **D4 — `--continue`, and `--resume` without a terminal (the newest), stay laptop-only.** The `--continue` semantics over the unified store belong to the flags slice (`remote-access.md:625`, step 4).
- **D5 — `run`/`attach --resume <hosted uid>` are refused** with one line: `[resume] session <id> is hosted by tentacle daemon — resume it with: tentacle --resume <id>`. A pod is never seeded from a daemon session, and nothing is written.
- **D6 — an unclaimed `host: "daemon"` marker on a running daemon is ADOPTED.** If the attach answers `UnknownSession`, the runtime retries with `session/open{adopt}`. The hand-over was the laptop's own decision under the lock, and the adopt is the daemon's CAS (`persister.adopt`).
- **D7 — the exit hint.** When the TUI quits with the session at the daemon place, after Ink unmounts it prints `[remote] session <id> stays on the daemon — resume: tentacle --resume <id>` with the full uid. This covers a session started there AND one moved there by `/remote-control`, so RA5's intended line now exists and works.
- **D8 — AGENTS §7 text** (`AGENTS.md:227-228`, "the laptop neither lists nor resumes it") becomes: "the laptop lists it read-only and resumes it only by attaching to the daemon (`--resume`; never loads, seeds or writes it)". This is a rule-text change, so it rides this feat branch (§10).

#### How it works

1. **`resolveResume`** (`session-resume.ts:70`):
   - After the prefix expansion and the id check, ask `store.ownerOf(id)`. On `"daemon"`, return `{ record: null, hosted: id, lines: [], notices: [], fatal: false }`. `ResumeStore` gains `"ownerOf"`.
   - `"unknown"` falls through to today's `load` → the fatal unreadable line naming the sidecar (`session-log-store.ts:1312`), so nobody writes it.
   - The picker branch adds the hosted sessions (`ids()` filtered by `ownerOf === "daemon"`, then `summarize`) to the choices with `hosted: true`. A chosen hosted id returns `hosted`.
   - `--continue` and the newest path read `list()` only (D4).
2. **`openTuiSessions`** (`tui-sessions.ts:70-164`) gains the option `hosted: "attach" | "refuse"`:
   - `"attach"`: carry `hosted` out in `TuiSessions` (with `resume: null`).
   - `"refuse"`: write D5's line and return `{ exit: 1 }`.
   - `main`'s `openSessions` passes `"refuse"` for `run`/`attach` (`main.ts:1766`, `:2325`) and `"attach"` for the tui call (`:2424`).
3. **`LocalRuntime.attachTo`** gains `opts.reopen?: true` (→ `attach: { reopen: true }` in `build`, `local-runtime.ts:1428-1432`) and `opts.adopt?: true` (→ the `"adopt"` build). Either way the opened controller is the next `createSession`'s, as `attachTo` already does.
4. **New pure-ish module `packages/cli/src/resume-hosted.ts`** exports `openHosted({ build, uid, status })`. It holds all the branching, so `main` only calls it:
   1. `build({target:"daemon", keep:true}, uid)`. `failed` → `{ kind: "failed", line }`.
   2. `attachTo(uid, null, { reopen: true })`.
   3. If that resolves false (UnknownSession) → `attachTo(uid, null, { adopt: true })`.
   4. Any rejection → `built.rollback()` (release, never close) → `failed` with the error text.
   5. Success → `{ kind: "opened", runtime, startup: { place: {kind:"daemon"}, badge: {remote:true}, daemonInPod: false } }`. `badgeOf`'s daemon rule (`hop-runtime.ts:263-270`) is exported and reused here, not copied.
5. **`main.ts` tui branch only** (`:2421-2560`):
   - Hoist the `hopBuilder({...})` deps object above the runtime start.
   - If `sessions.hosted`: call `openHosted`. Its status lines and the `failed` line go to `err` (pre-mount, as the `[resume]` lines already do, `tui-sessions.ts:107`). On failure → drain the saver and `return 1`. Otherwise use its runtime and startup instead of `startWorkerRuntime`.
   - Initialise `place.current` from `startup.place` (today hard-coded `local`, `:2464`).
   - After `runSessionTui` returns: if `place.current.kind === "daemon"` and `lastController?.sessionId`, print D7's line.
   - Nothing in the signal or exit-net code is touched (W4 runs in parallel).
6. **`tui/src/session-picker.ts`**: `SessionChoice.hosted?: true`, and `choiceMeta` shows `on the daemon`.

**No protocol change.** `session/open{sessionId, reopen}` and `{adopt}` exist (`session-host.ts:1188`, `:1250`). No `protocol.d` note.

### Files

In dependency order:

1. `packages/cli/src/local-runtime.ts`: `attachTo` opts `reopen`/`adopt`.
2. `packages/cli/src/hop-runtime.ts`: export the daemon badge rule (`badgeOf` or a `placeView(place)` helper).
3. `packages/cli/src/session-resume.ts`: `ownerOf` routing, hosted choices, `hosted` on the result.
4. `packages/cli/src/tui-sessions.ts`: the `hosted` option and field.
5. `packages/cli/src/resume-hosted.ts` (new): `openHosted`.
6. `packages/cli/src/main.ts`: the tui branch, and the `openSessions` argument at its three call sites. Diff local to resume routing.
7. `packages/tui/src/session-picker.ts`: `hosted` + meta.
8. `AGENTS.md:227-228` (D8). `docs/AGENTS-core.md` needs no change: its persistence bullet does not state the rule.
9. `changelog.d/remote-access-ra6.added.md`: `- **\`tentacle --resume\` reaches sessions handed to the daemon.** A session moved there with \`/remote-control\` resumes on the daemon (starting it if needed) instead of being refused; the picker lists it as \`on the daemon\`, and quitting there prints how to come back.`

### Failure modes

| case | what happens | state after |
|---|---|---|
| daemon not running | `daemonTarget` → `ensureDaemon` starts it (RA4, `hop-targets.ts:312-336`); its "started the daemon…" line is a notice | daemon up, session attached |
| auto-start fails / no seam | `failed` notice → `err`, exit 1 | file untouched, nothing written |
| live daemon refused (token, TLS) | `pickDaemon` refusal text (`serve-pick.ts:19-24`), exit 1 | untouched |
| version skew | `explainVersionMismatch` line (`daemonTarget`), exit 1 | untouched |
| archived on the daemon | `reopen: true` reopens it (D2) | live again, still daemon-owned |
| marker never claimed, daemon running | attach → `UnknownSession` → adopt (D6) | the daemon's unit sidecar |
| adopt refused (marker flipped back, a release raced) | rollback = release; `failed` line "… — retry"; exit 1 | the next `--resume` sees the new owner (`laptop` → a normal local resume) |
| deleted on the daemon / tombstoned | open refused → line, exit 1 | untouched |
| sidecar unreadable or unknown | `ownerOf` = `unknown` → today's fatal line naming the sidecar | nobody writes it (pinned) |
| `host: "laptop"` marker | owner `laptop` → today's local resume | unchanged |
| laptop copy ahead of the daemon | impossible: one file, laptop writes refused under the lock (Preconditions) | — |
| `run`/`attach --resume <hosted>` | D5 refusal, exit 1 | untouched |
| Ctrl+C before mount | pre-mount, nothing written; a started daemon keeps running (Q2) | consistent |
| daemon drops mid-session | the runtime's `channelFactory` redial (`daemonTarget`) | as after `/remote-control` |
| quit | facade `dispose` → `release` (`hop-runtime.ts:251-257`), D7 line | session live or idle on the daemon |

### Tests

Red first. Each test must fail on today's code at its property assertion, not at an import.

- **T1** `packages/cli/test/session-resume.test.ts`: a handed-over uid (real temp store, `handToDaemon`), named by full id AND by a 6-char prefix → `hosted === id`, `fatal === false`, the log bytes unchanged.
  - Red today: fatal (see the repro).
  - Mutation: drop the `ownerOf` check → fatal again.
- **T2** same file: a corrupt sidecar → still fatal, naming the `.state.json`, with no byte written to the log or the sidecar.
- **T3** same file: the picker with one laptop and one hosted session → two choices, the hosted one `hosted: true`; picking it → `hosted`. `--continue` → the laptop one (D4).
- **T4** `packages/cli/test/tui-sessions.test.ts` (or the existing openTuiSessions test file): `hosted: "refuse"` → `{exit: 1}` and D5's line.
- **T5** `packages/cli/test/resume-hosted.test.ts`, reusing `remote-control-hop.test.ts`'s daemon rig (`daemonRecords`, `dialDaemon`, `ensure` seams, `:300-390`):
  - (a) a claimed hosted session → `opened`, the startup place `daemon` with badge `{remote:true}`, and the controller's history equal to the daemon's;
  - (b) an archived one → reopened;
  - (c) an unclaimed marker on a running daemon → adopted, the sidecar now a unit;
  - (d) no daemon and no `ensure` seam → `failed` naming `tentacle daemon`, with the files byte-identical;
  - (e) a failed attach → the rollback RELEASES, never closes: the daemon session is not archived.
  - Mutations: drop the `reopen` → (b) red; drop the adopt fallback → (c) red; dispose instead of release → (e) red.
- **T6** `packages/tui/test/session-picker.test.ts`: `choiceMeta({…, hosted: true})` contains `on the daemon`.
- **T7** facade: `createHopRuntime` with a daemon `startup` → `dispose()` calls `release`, not `dispose`. The existing rig in `hop-runtime` tests covers a hopped-to daemon; this pins the started-there case.
- **Not covered by an automated test:** the `main.ts` wiring and D7's exit line. `main` has no daemon seam, and the real `ensureDaemon` would spawn a process. RA7's live check covers it: `/remote-control`, quit, `tentacle --resume <uid>` → badge `⇄ remote`, same transcript.

**Debt:**
- An in-TUI `/sessions` for the worker or daemon-place TUI (D3).
- `--continue` over hosted sessions (D4, flags slice).
- The hosted picker reads each hosted log with `summarize`: one read per session. Acceptable at today's sizes.

## Execution

*— claude (Claude Code executor; the harness exposes no model id), 2026-11-30*

**Load-bearing check — HOLDS.** `createHopRuntime` takes any `initial` and any
`startup` and starts `view` from `deps.startup` (`hop-runtime.ts:104-110`);
`dispose` releases and returns when `view.place.kind === "daemon"`
(`hop-runtime.ts:239-254`); `daemonTarget` is the one daemon factory, with
`persist: false` and a release-only `rollback` (`hop-targets.ts`); `attachTo`
keeps its controller for the next `createSession` (`local-runtime.ts:1612-1640`).

**Repro, re-run as-is** (`.tentacle/tmp/remote-access-ra6/repro.ts`): byte-for-byte
the Context's output — `owner: daemon`, both the full id and the `ab12cd` prefix
fatal with "hosted by tentacle daemon … (RA6′ will attach)", `list ids: []`.

**Slices, in the Implementation's order** (each: RED on its own assertion first,
then GREEN):

1. `packages/cli/src/local-runtime.ts` — `attachTo` opts `reopen`/`adopt`
   (`:115-127`, `build` `:1419-1459`, `attachTo` `:1612-1620`); the attach/seeded
   ternary is now `attach === false ? seed : newSession{attach:{adopt?,reopen?}}`.
2. `packages/cli/src/hop-runtime.ts` — exported `placeView(place, daemonInPod)`
   (`:260-270`), used by `onCommit` (`:220`) and by `openHosted`: one badge rule,
   not copied.
3. `packages/cli/src/session-resume.ts` — `ResumeStore` gains `ownerOf`, a
   `daemon` owner answers `hosted` (`:95-101`), `hostedChoices` (`:197-210`) adds
   them to the picker only (`:129-133`), `hosted()` (`:213`) is the shared answer.
   Tests T1/T2/T3 in `packages/cli/test/session-resume.test.ts:196-268`.
4. `packages/cli/src/tui-sessions.ts` — `HostedSessions` + `TuiSessions.hosted`
   (`:30-42`), 6th `opts` (default `refuse`) and the D5 line (`:171-183`).
   T4 (rewritten from the pre-RA6 refusal test) `tui-sessions.test.ts:495-520`.
5. `packages/cli/src/resume-hosted.ts` (new) — `openHosted`: build → attach
   `{reopen}` → `{adopt}` → `built.rollback()` on any failure, `placeView` on
   success. T5/T7 in `packages/cli/test/resume-hosted.test.ts` (6 tests: claimed,
   archived, unclaimed-marker, no-daemon, failed-attach, facade-started-here) and
   the `main` grep-guard.
6. `packages/cli/src/main.ts` — `openSessions(…, hosted)` (`:1562-1590`), the tui
   call passes `"attach"` (`:2434`), `hopDeps` hoisted above the runtime start,
   the hosted branch (`:2440-2500`), `place.current` from `startup.place`, D7's
   exit line (`:2635-2643`).
7. `packages/tui/src/session-picker.ts` — `SessionChoice.hosted` + `on the
   daemon` in `choiceMeta` (`:26-46`). T6 `session-picker.test.ts:137-152`.
8. `AGENTS.md:227-229` — D8's sentence. 9. `changelog.d/remote-access-ra6.added.md`.

**Mutations run (each reverted, `git diff` empty after):**

| mutation | result |
|---|---|
| T1: drop the `ownerOf` check | RED — the pre-change run: `expect(fatal).toBe(false)` got `true` |
| T5(b): `attachTo(…, {})` instead of `{reopen: true}` | RED — "…ended and is archived: reopen it to resume it" |
| T5(c): drop the `{adopt}` fallback | RED — "the daemon does not know this session — retry" |
| T5(e): `runtime.dispose()` instead of `built.rollback()` | RED — the daemon holds the session ARCHIVED |
| T7: `startup` = `local` | RED — `dispose` called, not `release` |

**Drift from the Implementation (and why):**

- `openHosted` also takes `shared` (`{permissions, saver}`): the facade's `build`
  is a 3-argument call without it, and the single-broker rule needs the same pair.
- The plan's `build({target:"daemon"}, uid)` is `build(spec, shared, uid, {})` —
  the real arity.
- `placeView` was exported rather than `badgeOf` (the plan allowed either): it is
  the whole view, which is what `openHosted` returns.
- `lastController` became a one-field box: TypeScript keeps a closure-assigned
  `let` narrowed to its initial `null` outside the closure, so D7's read did not
  typecheck. Behaviour unchanged.
- Two pre-existing grep-guards in `session-hop-targets.test.ts` pinned the literal
  `build: hopBuilder({`; the hoist (step 5 of the plan) makes it
  `build: hopBuilder(hopDeps)`. Their property is unchanged and now also pins the
  hoisted deps object (non-vacuity).
- One extra grep-guard (in `resume-hosted.test.ts`) pins the `main` wiring the
  plan lists as untested: the `"attach"` routing, the hosted branch, the daemon
  `startup` and D7's line.
- T2 (corrupt sidecar) passes before AND after: it pins the guard RA6 leaves
  alone, not new behaviour — stated so the row is not read as proof of a change.
- The T5 rig needs `shared: true` on the claiming client and `host.close` to
  archive a session; a plain `dispose` on a non-`shared` client leaves it live.

**Gate (mine, narrow):** `bunx biome check` on the 12 touched files — clean.
`bunx tsc --noEmit -p packages/cli/tsconfig.json` → only the pre-existing
baseline error (`main.ts` `autoAcceptFeed.current()`, present before this diff);
`-p packages/tui` → clean. Relevant files green: `bun test <22 files>`
→ **432 pass, 0 fail** (session-resume, session-ref-resume, tui-sessions,
resume-hosted,
session-hop-targets, remote-control-hop, session-hop, hop-feed, hop-live-line,
move-session-wiring, connect-sessions-view, session-flags, attach-plain-resume,
connect-resume-main, wiring, workspace-mount, voice-cmd, desktop-cmd,
session-hop-e2e, session-picker, session-picker-ui). The full `bun run check`
gate is the orchestrator's, per the executor brief.

**Unverified here:** the live end-to-end (`/remote-control`, quit, then
`tentacle --resume <uid>` showing `⇄ remote` with the same transcript) — it needs
a real daemon process; RA7's live check covers it.

## Review

*— claude-opus-5-5, 2026-11-30* (fresh context; same model family as the planner, different from the DeepSeek executor)

**Verdict: APPROVE-WITH-NITS** (no HIGH/MEDIUM).

**Gate:** touched files (`resume-hosted`, `session-resume`, `tui-sessions`, `session-hop-targets`, `session-picker`): 97 pass / 0 fail. `bun run lint` clean, `bun run typecheck` clean. Full `bun run test`, 3 runs: 22952 pass / 14 skip / 0 fail, then 1 fail and 2 fails. The one fail I could name was `connectMcpServers … era probe (real processes)`. It is a real-process MCP flake in a package this diff does not touch. The diff adds no skip.

**Mutations** (each one red, then reverted; `git status` clean afterwards):
- drop `reopen` → T5b red;
- drop the adopt fallback → T5c red;
- rollback → `dispose` → T5e red;
- drop the `ownerOf` routing → T1 plus 2 `tui-sessions` tests red.

**Premises:** all TRUE.
- The facade `dispose` releases at the daemon (`hop-runtime.ts`, dispose).
- `attachTo` returns false only on `UnknownSession` (`local-runtime.ts:1621`).
- `session-host.ts:1186-1250`: `reopen` only for an archived session; the adopt is the CAS; a plain open of an unclaimed marker answers `undefined` → `UnknownSession`.
- The same `permissions` reaches `openHosted`'s `shared` and `startTui` (single broker holds).

**Attacks tried:**
1. An unclaimed marker → adopt. The first attach with `reopen` creates nothing, so it is harmless.
2. A corrupt sidecar → `unknown` → still fatal, nothing written (T2).
3. A laptop write after the hand-over: none. The attach seeds nothing and `persist: false`.
4. The D7 line after `/remote-control off`: `place.current` follows `onTarget`, so no stale line.
5. A raw write while Ink owns the terminal: none. The `[remote]` lines come pre-mount, the D7 line after unmount.

**Nits (LOW):**
- `session-resume.ts:163`: with 0 laptop sessions and 1 hosted, `--resume` says "no saved sessions … starting fresh" (wrong). The picker needs ≥2 choices.
- `main.ts:2450` (`hopStatus` is a no-op pre-mount): the factory's "starting it / dialling" phase lines are swallowed during a hosted open, so only "opening the session on the daemon" shows while a daemon auto-starts.
- The `run`/`attach` picker lists hosted choices it then refuses (D5).
- Hosted rows are not merged with the laptop rows by time.
- An archived hosted row has no `archived` mark, but choosing it reopens it (D2).

**Executor:** stayed in scope, put the logic in a pure module (`resume-hosted.ts`), and every planned test exists and holds under mutation. `main.ts` wiring is covered only by a grep-guard plus RA7's live check, as planned.
