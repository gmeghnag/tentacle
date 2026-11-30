# feat/remote-access-u0b — one session store per project (laptop + daemon), ownership by the state file

Type: feat · Size: M · Blast: load-bearing · Suited: Opus plan + fresh-context Opus review, DeepSeek exec

> **Status:** implementation — APPROVED (owner delegated the details; no AGENTS §7 trust rule weakened, no new log entry type)
> **Branch:** `feat/remote-access-u0b`
> **Changelog:** `changelog.d/remote-access-u0b.changed.md`

## Context

*— claude-opus-5-5, 2026-11-30*

Slice U0b of `docs/feat/remote-access.md` (Slices table `:580`, Execution order `:604`). It builds on U0a (merged `f868e470`), which added the ownership classifier `packages/daemon/src/session-owner.ts` and the v6 marker in `daemon-state-file.ts`. Nothing calls them yet.

**Owner decisions this slice follows:**
- **Q-U3** (`remote-access.md:598`): the laptop TUI and `tentacle daemon` REUSE `<configDir>/sessions/<projectKey>/`. A log with no state file is a laptop-written local session, which is every file there today, so local history keeps working with no migration code. "Old `serve` sessions stay in `<configDir>/daemon/<projectKey>/`, untouched, not loaded."
- **Q-U1** (`:600`): the phone lists only daemon-hosted sessions. Laptop sessions stay invisible to devices.

**Today, two stores:**
- Laptop: `<configDir>/sessions/<key>/`, built in `openTuiSessions` (`packages/cli/src/tui-sessions.ts:84-96`).
- Daemon: `daemonStoreDir` = `<configDir>/daemon/<key>/` (`packages/cli/src/serve.ts:223-225`), used for the store (`:646`), the lock (`:605`), tombstones (`:655`) and the relay secret (`:710`, `relay-secret.ts:1-15`).

**Why sharing one directory needs more than a path change:** the daemon's start-up reload sets aside every log that has no state file (`serve.ts:1001-1009`). In a shared directory that is every laptop session.

**Repro** (2026-11-30, this branch = `main` 3695f2f2). It writes a laptop log exactly as the laptop writes one into the directory a daemon reloads, then runs a real `startDaemon`:

`.tentacle/tmp/remote-access-u0b/repro.ts`:
```ts
import { mkdtemp, readdir, rename } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LogSessionStore } from "@tentacle/daemon";
import { loadConfig } from "../../../packages/cli/src/config.ts";
import { daemonStoreDir, startDaemon } from "../../../packages/cli/src/serve.ts";

const root = await mkdtemp(join(tmpdir(), "u0b-"));
process.env.TENTACLE_CONFIG_DIR = join(root, "config");
const config = await loadConfig({ cwd: root });
const dir = daemonStoreDir(config);
const uid = crypto.randomUUID();
const laptop = new LogSessionStore(dir);
const aside = await laptop.saveAside(uid, { cwd: root, model: "m", createdAt: Date.now() },
  [{ role: "user", content: "hello from the laptop" }, { role: "assistant", content: "hi" }] as never,
  { text: "", source: "auto" } as never);
await rename(aside, laptop.file(uid));
console.log("before:", (await readdir(dir)).filter((n) => !n.startsWith(".")));
const notices: string[] = [];
const server = await startDaemon(config, { host: "127.0.0.1", port: 0, onNotice: (l) => notices.push(l) });
await server.stop();
console.log("after: ", (await readdir(dir)).filter((n) => !n.startsWith(".")));
console.log("notices:", notices.filter((n) => n.includes(uid.slice(0, 8)) || n.includes("aside")));
```
```
before: [ "5b0b4722-83a4-4f22-a940-c1fdc08fd676.jsonl" ]
after:  [ "relay.json", "5b0b4722-83a4-4f22-a940-c1fdc08fd676.stale-1796040330181-51a3f130.aside" ]
notices: [ "set …/5b0b4722-….stale-1796040330181-51a3f130.aside aside: a log with no state file (a session cut before its first save landed)" ]
```

The repro shows two things:
1. The laptop session is gone from `<uid>.jsonl`.
2. `relay.json`, which holds the phone's relay address, is created in that same directory.

So the store root cannot simply be swapped: the daemon-only files must stay where they are (decision D1).

## Implementation

*— claude-opus-5-5, 2026-11-30* · **APPROVED** (owner delegated the details; every choice below is under "Orchestrator decisions". No AGENTS §7 trust rule is weakened. There is no new session-log entry type and no `critical: true` question. There is no protocol change.)

### Load-bearing assumption

**Every write and remove of one uid, by the laptop or by the daemon, serializes on the same `.<uid>.lock`.** So an ownership check made under that lock sees the current owner, and no write of the other side can slip in between.

- Both sides write through `LogSessionStore`:
  - the laptop saver's store (`tui-sessions.ts:90`);
  - the daemon's store (`serve.ts:646`), through `SessionPersister` (`session-persister.ts:248`, `:313`, `:341`, `:623`).
- `run()` takes `this.lock(id)` before every op: write + sidecar, `state`, `aside`, `dropState`, `blob`, `artifact`, `remove` (`session-log-store.ts:614-638`). A fork takes the new id's lock (`:693`).
- The lock is per file name in the store directory (`lockFile`, `:352-354`). One directory therefore means one lock per uid for both processes.
- A live holder is waited for. Takeover happens only when the holder is dead or the lock is stale (`:1077-1123`).
- The ownership flip U0c will write is a `writeState` op, which is also under the lock (`:370`, `:624`).

### Preconditions

- **The classifier exists and both predicates share it** (`session-owner.ts:33-49`):
  - an absent sidecar or a `host: "laptop"` marker → laptop;
  - a v1–v5 unit or a `host: "daemon"` marker → daemon;
  - an unreadable or unknown sidecar → nobody writes.
- **v1–v5 units still mean "daemon"** (U0a decision 1, `remote-access-u0a.md` Review). The files in the owner's old store would load unchanged if they were moved.
- **The daemon reads the store only through** `readRaw`, `readState` and `daemonFiles` (`session-persister.ts:393`, `:436`; `serve.ts:983`). It never calls `load`, `list`, `loadAll` or `scan` (search of `packages/daemon/src` and `serve.ts`). So the laptop-view filters below cannot change what the daemon sees.
- **The only daemon code that acts on files it did not just create:**
  - the start-up reload: orphan states, blob orphans, the log loop (`serve.ts:983-1035`);
  - a `session/open` that CREATES a session under a client-chosen id (`session-host.ts:1232-1265`).

  `delete` of an id that is not in the registry touches nothing (`session-host.ts:1284-1302`).
- **`open` is synchronous by design** (`session-host.ts:1176-1187`). Its async pre-step is `prepareOpen`, which the connection awaits first (`connection.ts:1193`, `:1216`). A disk check fits there.
- **The laptop's production writers all build their store in `openTuiSessions`** (`tui-sessions.ts:90`): `main.ts:1527`, `:2181` and `relay.ts:348` go through it. The other `new LogSessionStore` in `src` are readers:
  - `tui-sessions.ts:174` (load);
  - `session-projects.ts:30`, `:85`, `:180` (load, ids);
  - `logs-cmd.ts:165`, `:267`, `:294` (raw read, list);
  - `worker.ts:73` (artifact reader).
- **A refused save is already one notice**, and `clean()`/`cleanFor` turn false (`session-saver.ts:241-298`, `nextSaveState`). A typed rejection from the store needs no new reporting path.
- **Tombstones are applied before the log loop** (`serve.ts:958-976`). A daemon remove deletes the state file first, then the log (`session-log-store.ts:404-405`).
- **The relay identity is per project in `daemonStoreDir`** (`relay-secret.ts:1-15`; `serve.ts:710`, `:1104`). `devices reset` deletes it under `<configDir>/daemon/*/` (`devices-cmd.ts:266-290`).
- **`tentacle logs` already searches both roots**, `sessions/` and `daemon/` (`logs-cmd.ts:247-260`). It reads a state file through `parseSidecar`, which reports a marker as an error (`:197-205`; U0a debt).

### Design

**1. Directory split.** `<configDir>/sessions/<key>/` holds session files, of both owners:
- `<uid>.jsonl`, `<uid>.state.json`, asides, `.<uid>.lock`;
- `<uid>.attachments/`, `<uid>.artifacts/`.

`<configDir>/daemon/<key>/` keeps the daemon-only per-project state:
- `.lock` (one daemon per project);
- `relay.json`;
- `deleted-sessions`.

Two helpers, one truth: `sessionStoreDir(configDir, cwd)` in a new `packages/cli/src/session-dirs.ts`, and `daemonStoreDir` (unchanged path, comment updated). `startDaemon` builds the `LogSessionStore` on `sessionStoreDir`. The lock, `TombstoneFile` and the relay stay on `daemonStoreDir`.

**2. The laptop view of the store.** `LogSessionStoreOptions.laptop?: true`, built by ONE factory, `laptopSessionStore(dir, opts)` in `session-dirs.ts`. Every laptop construction in Preconditions uses it, except `logs-cmd` (a read-only viewer of both owners) and `worker.ts` (an artifact reader). With `laptop: true`:
- **(a) Write refusal under the lock.** In `run()`, after `this.lock(id)` and before any op except `forget`, and in `writeFork` under the fork id's lock: read `<uid>.state.json` as a `SidecarRead`, then apply `laptopWriteRefusal`. When it refuses, throw a new exported `OwnerRefusedError`. It is re-thrown as is, like `LockBusyError` (`:640-645`).
  - `daemon-owned`: "session <8> is hosted by tentacle daemon — this terminal no longer saves it".
  - `unreadable`: "<file>: <reason> — not written".
  - No byte is written.
- **(b) `load(id)`.** After the log parses, the same read and predicate apply. On a refusal it returns `{ status: "unreadable", file, reason }`:
  - for a daemon-owned id the reason is "it is hosted by tentacle daemon — open it with `tentacle connect` (RA6′ will attach)";
  - for an unreadable sidecar, the sidecar's reason.

  So `--resume <id>` exits 1 with the reason (`tui-sessions.ts` path), and `readSessionRecord` throws.
- **(c) `scan()`/`list()`.** A daemon-owned id is SKIPPED: it is neither a record nor `skipped`. So the picker and `--continue` never offer it. An unreadable sidecar goes into `skipped`, with its reason.

A private `readSidecar(id): Promise<SidecarRead>` maps `readStateText` (`:1266-1284`) to the U0a type, and (a), (b) and (c) share it.

**3. The daemon reload (`serve.ts` `reloadedHost`).** The tombstone pass is unchanged. Then:
- **Orphan states:** unchanged.
- **Blob orphans:** removed ONLY for a tombstoned id (`sessionHost.isDeleted`). A blob dir with no log may be a laptop session's upload that landed before its first log write.
- **The log loop:**
  - A tombstoned id: finish the removal, as today.
  - Otherwise, read the sidecar (persister `readSidecar` → store `readState`, mapped) and call `reloadDecision`:
    - `ignore` (no sidecar, or `host: "laptop"`): `continue`. Nothing is written, set aside or blocked, and there is no notice per file.
    - `refuse`: `persister.block(id)` plus the existing "skipped … (left as is)" notice.
    - `load` of a **marker** (`host: "daemon"`, only U0c writes it): block plus the notice "session <id> was handed to the daemon by a newer step (U0c) this build cannot load — left as is".
    - `load` of a **unit**: today's path (`loadState` → archived index, or `load` → restore).
  - The `missingState` → `setAside` branch (`:1001-1009`) and its `NO_STATE` use are removed.
- **"Restored" notice:** names `sessionStoreDir`.

**4. Old-store notice (D2).** After the reload, the daemon lists ONLY the names in `daemonStoreDir` (a `readdir`, no read). When it finds `*.state.json` or `*.jsonl`, one notice:

> `<n> sessions of an older tentacle daemon in <daemonStoreDir> are not loaded (they are left untouched; tentacle logs <id> still reads them) — to host them again, stop the daemon and move their files to <sessionStoreDir> (see CHANGELOG)`

Nothing in that directory is opened, moved, set aside or deleted (Q-U3).

**5. No daemon session under a laptop id.** In `SessionHost.prepareOpen`, the case is a `sessionId` that is not live, not archived and not deleted, with a persister, where the open would create (`create === true` or seeded). If `await persister.onDisk(id)` (store `readState(id).status !== "absent"`) is true, throw `RpcError(ErrorCode.InvalidParams, "session <id> exists on this computer but is not hosted by the daemon")`. This is the existing JSON-RPC code (`protocol/src/jsonrpc.ts:20`): no protocol change.

This is also a Q-U1 guard: a paired device cannot create a daemon session over a local session's file by guessing its uid.

**6. `tentacle logs`.** `readableEntries` uses `parseStateFile`. A marker means the whole current segment with no notice: a laptop marker's `logHead` is stale once the laptop appends, and a daemon marker carries no unit. A unit is cut at `logHead`, as today. `candidateDirs` keeps both roots, so old sessions stay readable.

**7. AGENTS §7 "Persistence…" bullet.** This is part of the branch (the rule change rides the feat, §10). Replace the sentence that runs from "A `serve` daemon additionally writes each live session to `<configDir>/daemon/<projectKey(cwd)>/`" through "It reloads them on start (one daemon per store: a lock)" with:

> A `serve` daemon additionally writes each session it hosts into the SAME per-project directory as the laptop, `<configDir>/sessions/<projectKey(cwd)>/`, in the same log format (`<uid>.jsonl`, its OWN entries: the daemon is trusted), plus a small whole-file state sidecar `<uid>.state.json` (turn, pending asks, keys, title, archive stamp, and the log entry it pairs with), written AFTER the log. A write lands when its sidecar does, and a reload reads the log only up to the entry the sidecar names (a crash during a rewrite, which leaves no such entry, loads the log's last segment instead and starts a new lineage).
>
> **One writer class per session, named by its sidecar** (`daemon/src/session-owner.ts`):
> - no sidecar, or a `host: "laptop"` marker → a laptop session: laptop main threads write it; the daemon never loads, writes, sweeps or sets it aside, and refuses to create a session under its id, so pod-supplied history never reaches the trusted daemon by itself;
> - a daemon state file → the daemon's: every laptop write and remove re-reads the sidecar under `.<uid>.lock` and refuses, and the laptop neither lists nor resumes it;
> - an unreadable or unknown sidecar → nobody writes it.
>
> The daemon reloads its own sessions on start. There is one daemon per project: the `.lock` in `<configDir>/daemon/<projectKey>/`, which also keeps the relay identity and the tombstones (daemon-only state, never session files). Session files an older build left in `<configDir>/daemon/<projectKey>/` are never loaded, moved or written; a start-up notice counts them.

The rest of the bullet is unchanged. `docs/AGENTS-core.md` §7 Persistence pointer: add "shared per-project dir, owner = sidecar".

#### Orchestrator decisions

- **D1 — split, not swap.** Session files go to `sessions/<key>/`. `.lock`, `relay.json` and `deleted-sessions` stay in `daemon/<key>/`.
  - **Why:**
    - `relay.json` is the phone's relay address (`relay-secret.ts:1-15`). Recreating it in a new directory hands every paired phone a new id with no explanation, the exact failure that file's comment forbids.
    - Keeping `.lock` there means an old-build daemon and a new-build daemon of one project still exclude each other.
  - **Rejected:** moving the whole directory, which breaks pairing and puts daemon-only state into the laptop's folder.
- **D2 — the old store, exactly per Q-U3, never silently hidden.**
  - The build never loads, moves, writes or deletes `daemon/<key>/` session files.
  - One start-up notice counts them and says how to keep them. `tentacle logs` still reads them.
  - The owner's daemon in `~/assistant` (3 live + 25 archived) is restarted on this build only by the runbook below. A v1–v5 unit is daemon-owned (U0a), so moved files load unchanged: same uids, same relay id, same tombstones.
  - **Rejected:**
    - a dual-root daemon: compat code the owner ruled out;
    - an automatic move: migration code, ruled out;
    - refusing to start: it blocks the daily driver.
- **D3 — the laptop view is an option on the one store class, built by one factory.** The default is off, so the ~170 daemon/test constructions that write sidecars keep their meaning. The factory plus a test that mutates it away (Tests T3) keep a forgotten opt-in from passing silently.
- **D4 — a daemon open of a laptop uid → `InvalidParams`.** It is an existing code, so no protocol change and no `protocol.d/` note.
- **D5 — a daemon-owned uid in the laptop's `--resume`.** It is refused with a pointer, not attached; attaching is RA6′. In the picker and `--continue` it is skipped. These sessions were never in the laptop's list, so nothing that was visible disappears.
- **D6 — the blob-orphan sweep runs only on tombstoned ids.** The cost is a leaked blob dir of a daemon session that uploaded but never wrote a log. Bytes are kept, never lost, and the leak is named here.
- **D7 — a `host: "daemon"` marker on reload → blocked plus a notice in U0b.** U0c teaches the adopt path.

**Runbook: restarting the owner's `~/assistant` daemon on this build.** The orchestrator runs it, with the owner's OK, as for any daemon restart. Run it with `/bin/sh` (zsh errors on an unmatched glob). Rehearse it first on a copy of the folder under `.tentacle/tmp/remote-access-u0b/`.

```sh
# 1. stop the running daemon (old build), so the store lock is free
old=~/.config/tentacle/daemon/<assistant-key>; new=~/.config/tentacle/sessions/<assistant-key>
mkdir -p "$new"
for f in "$old"/*.jsonl "$old"/*.state.json "$old"/*.aside "$old"/*.attachments "$old"/*.artifacts; do
  [ -e "$f" ] && mv -n "$f" "$new"/
done
ls -A "$old"   # expect only .lock, relay.json, deleted-sessions; anything else = a name clash, left in place: STOP
# 2. start the new build; expect "restored 3 sessions, 25 archived, from <new>" and the phone reconnecting on the same relay id
```

Rollback means moving the same files back before starting an older build.

### Files

In dependency order:

1. `packages/daemon/src/session-log-store.ts`:
   - the `laptop` option;
   - private `readSidecar`;
   - the under-lock refusal in `run()` and `writeFork`;
   - `OwnerRefusedError` (exported), re-thrown at `:640-645`;
   - the `load` and `scan` filters;
   - the module comment.
2. `packages/daemon/src/session-persister.ts`: `onDisk(id)` and `readSidecar(id)` (through `DaemonStore.readState`, `:54`). Drop `NO_STATE`/`missingState` if no caller is left.
3. `packages/daemon/src/session-host.ts`: the `prepareOpen` disk check (design 5).
4. `packages/daemon/src/index.ts`: export `OwnerRefusedError` (and `SidecarRead` if the cli needs it).
5. `packages/cli/src/session-dirs.ts` (new): `sessionsRoot`, `sessionStoreDir`, `laptopSessionStore`.
6. `packages/cli/src/serve.ts`: store on `sessionStoreDir`; the reload (design 3); the old-store notice; the `daemonStoreDir` comment.
7. `packages/cli/src/tui-sessions.ts` (`:90`, `:174`) and `packages/cli/src/session-projects.ts` (`:30`, `:85`, `:180`): the factory.
8. `packages/cli/src/logs-cmd.ts`: `parseStateFile` in `readableEntries`.
9. Tests (below), plus the path churn in existing tests that read SESSION files through `daemonStoreDir`. The ones that read `relay.json` keep it: `serve-persistence`, `serve-relay`, `serve-limits`, `voice-turn-f10`, `serve-push`, `serve-mcp`, `serve-a2a-e2e`, `output-streams`, `images-off-runtime`, `config-run`, `serve-hooks-trust`, `logs-cmd`, `main`, `session-flags`, `pod-resident`, `serve-signal-record`.
10. Docs:
    - `AGENTS.md` §7 (design 7) and `docs/AGENTS-core.md` §7 pointer;
    - `docs/feat/remote-access.md`: the "Decision: one store per project" section (`:498-563`) now reads `sessions/` and D1's split, "Old files" (`:551`) per D2, and U0a decision 1 ("units stay v1–v5") replaces "A new sidecar field" (`:514`);
    - `changelog.d/remote-access-u0b.changed.md`:

      > - **`tentacle daemon` keeps its sessions beside your local ones.** Daemon sessions are now saved in `~/.config/tentacle/sessions/<project>/`, and a local session and a daemon session never write each other's files. Sessions an older daemon kept in `~/.config/tentacle/daemon/<project>/` are not loaded (the daemon says how many at start; `tentacle logs <id>` still reads them). To keep hosting them, stop the daemon and move their `*.jsonl`, `*.state.json`, `*.aside`, `*.attachments` and `*.artifacts` into the new folder; leave `relay.json` and `deleted-sessions` where they are, so paired phones keep working.

### Failure modes

| case | convergence |
|---|---|
| **Two writers, laptop TUI + daemon, one uid: a client opens a laptop uid on the daemon** (`create`/seeded) | `prepareOpen` refuses with `InvalidParams` (design 5). Nothing is written. A race between that check and the laptop creating the same random uid in between: the daemon's first unit is a cold REPLACE, so the laptop content it does not contain is set aside first (`session-log-store.ts:9-14`), and the laptop's next write is refused (daemon-owned), with one notice. Nothing is lost. |
| **Two writers: the laptop resumes a daemon-owned uid** | `load` refuses with a pointer. `--continue` and the picker never offer it (design 2b, 2c). |
| **Two writers: a laptop writer still running when the owner flips** (U0c) | Every laptop op re-reads the sidecar under `.<uid>.lock`. The first one after the flip throws `OwnerRefusedError`, with one notice and zero bytes written. A second TUI of a detached run converges the same way. |
| **Two writers: an older (pre-U0b) tentacle binary** in the same `sessions/<key>/` | It ignores state files, so it may list, resume and write a daemon session. No version can stop it (U0a note). Its replace sets aside what it does not contain. The daemon then misses its `logHead` and takes the "crash during a rewrite" path: last segment, new lineage, with a notice. Nothing is silently lost. Mitigation: update `~/bin/tentacle` and the daemon together. An old and a new daemon of one project still exclude each other (D1: same `.lock`). |
| **Crash between log and sidecar: the daemon's FIRST unit** | A log with no sidecar is now a laptop session. The reload ignores it (no aside), and the local `/sessions` shows it (parent doc FM 5). The phone never had a durable copy acknowledged. |
| **Crash between log and sidecar: a later daemon unit** | Unchanged: the reload reads up to the old sidecar's `logHead` (`daemon-state-file.ts:14-17`). |
| **Crash during a daemon remove** (state file gone, log left) | The tombstone pass runs first and finishes it (`serve.ts:995-999`), before the log could pass for a laptop session. |
| **A laptop session adopted later** (U0c) | The flip writes a v6 `host: "daemon"` marker under the lock. From then on U0b's laptop refusal holds. A U0b-only build that meets such a marker blocks it with a notice (D7) and never writes it. A `host: "laptop"` marker (a hand-back) is ignored by the reload and is writable by the laptop. |
| **The owner's live daemon in `~/assistant` restarts on this build WITHOUT the runbook** | It restores 0 of its own sessions. The 3 live + 25 archived stay byte-identical in `daemon/<key>/`, and the D2 notice names the count and the fix. The phone keeps its pairing (same `relay.json`) but sees none of them until the move. They are hidden, never lost, and said so. With the runbook: 3 restored + 25 archived, the same relay id. |
| **A sidecar that is unreadable or of an unknown version** | The reload blocks it with a notice. The laptop lists it under `skipped` and refuses to write it. Nobody writes it (U0a table). |
| **A laptop blob dir with no log** (an upload before the first save) when the daemon starts | Left alone (D6). Only a tombstoned id's blobs are swept. |
| **A device deletes a laptop uid** | `delete` of an id not in the registry returns false and touches nothing (`session-host.ts:1284-1302`). |
| **Empty or missing `sessions/<key>/`** | Created on the first write (`session-log-store.ts:609`). `daemonFiles` and `ids` of a missing folder → none (`:1293-1296`, `:1361-1364`). |
| **Version skew of the state file** | v1–v5 units load as before; v6 is per U0a. An older build refuses v6 loudly (`daemon-state-file.ts:392`). |

### Tests

Red before green on the property's assertion (AGENTS §9). Iterate with `bun test <file>`.

- **T1** (`cli/test/serve-persistence.test.ts`): "a daemon session's files land in `sessionStoreDir`; `relay.json`, `.lock` and `deleted-sessions` stay in `daemonStoreDir`, and the relay id is the same across a restart". RED on `main`: the log is in `daemon/<key>/`.
- **T2** (same file): "a daemon start beside a laptop session leaves it byte-identical". Setup: a log written by `laptopSessionStore`, plus a laptop blob dir with no log. After start and stop: same bytes, no `.aside`, no `.state.json`, the blob dir is kept, and `session/list` does not show the session. **RED order:** land T1's dir switch first. T2 is then red (set aside, as in the repro). The reload filter makes it green. Mutation: restore the `setAside` branch → red.
- **T3** (`daemon/test/session-log-store.test.ts`, plus one `cli/test/tui-sessions.test.ts` case): "a sealed laptop writer refuses after the flip". Steps: the laptop store writes session L, the test writes `encodeOwnerMarker({host:"daemon"})`, then write, remove, putBlob and fork-into-L each reject with `OwnerRefusedError`, and the log bytes are unchanged.
  - Mutation: drop the re-check → double write → red.
  - Mutation: build `openTuiSessions`' store without the factory → the cli case is red.
  - A `host:"laptop"` marker → the write lands.
- **T4** (same files): the laptop view. `list()` skips a daemon-owned id and lists an unreadable-sidecar id in `skipped`. `load()` of a daemon-owned id → `unreadable` with the pointer. `openTuiSessions` `--continue` never picks it. Mutation: drop the `scan` filter → red.
- **T5** (`daemon/test/session-host*.test.ts` or `persistence.test.ts`): `session/open{sessionId: L, create: true}` and `{sessionId: L, messages}` on a laptop uid → `InvalidParams`, and L's files are untouched. An absent uid still creates. Mutation: drop the check → red.
- **T6** (`cli/test/serve-persistence.test.ts`): reload classes. A `host:"laptop"` marker is ignored, with no notice and its files unchanged. A `host:"daemon"` marker is blocked, with the D7 notice and its files unchanged. A v5 unit is restored.
- **T7** (same file): the old store. A v5 unit plus its log in `daemonStoreDir` → not restored, the D2 notice with the count, every byte unchanged, and `relay.json` untouched. Then, after the runbook's moves done in the test, it is restored. RED on `main`: today it is restored from `daemon/<key>/`.
- **T8** (`cli/test/logs-cmd.test.ts`): a laptop marker beside a 2-segment log → the whole current segment, with no `[logs]` notice. RED on `main`: the "ownership marker" notice.

**Gate:** `bun run check`, against the lint baseline (clean).

## Execution

*— deepseek (first pass, stopped by the watchdog) + claude-opus-5-5 (resume, finish), 2026-11-30*

**Load-bearing check, re-run:** holds. `lockFile` is `join(this.dir, ".<uid>.lock")` (`session-log-store.ts:371-372`); `run()` takes `this.lock(id)` (`:633`) BEFORE the laptop refusal; `writeFork` takes the fork id's lock (`:717`) before its own refusal. Laptop and daemon now build their store on the same directory, so it is the same lock file.

**As built, in order:**
1. `session-log-store.ts`: `laptop` option; private `readSidecar` (over `readStateText`) and `refuseUnwritable`; the refusal under the lock in `run()` (every op but `forget`) and `writeFork`; `OwnerRefusedError` (exported, re-thrown as is in `run()` and `writeFork`); the `load` and `scan` filters; module comment.
2. `session-persister.ts`: `onDisk(id)` and `readSidecar(id)` over `DaemonStore.readState`.
3. `session-owner.ts`: `laptopOwned(read, id)` (shares `classify`).
4. `session-host.ts` `prepareOpen`: the create check (design 5).
5. `cli/src/session-dirs.ts` (new): `sessionsRoot`, `sessionStoreDir`, `laptopSessionStore`.
6. `serve.ts`: store on `sessionStoreDir`; blob sweep only for tombstoned ids; the log loop via `reloadDecision` (ignore / refuse / daemon marker blocked with the D7 notice / unit as before); the `setAside` branch removed; the D2 old-store notice (`olderSessionFiles`, names only); "restored" names `store.directory`; `daemonStoreDir` comment.
7. `tui-sessions.ts`, `session-projects.ts`: the factory. `logs-cmd.ts`: `parseStateFile`, marker → whole current segment.
8. Tests: T1, T2, T2b, T5, T6, T7 + D6 sweep (`serve-persistence`); T3, T3b, T4 (`daemon/session-log-store`); `--continue`/`--resume` cases (`tui-sessions`); T8 (`logs-cmd`). Path churn: `serve-a2a-e2e`, `serve-mcp`, `serve-push`, `voice-turn-f10`, `serve-limits` (also clears `sessions/`), `tui/attach-connect.e2e` (reads logs from `sessionStoreDir`).
9. Docs: AGENTS.md §7 (design 7), `AGENTS-core.md` pointer, `remote-access.md` ("Where", owner field per U0a decision 1, "Old files" per D2), `changelog.d/remote-access-u0b.changed.md`.

**Drift from Implementation (and why):**
- **Design 5:** refuses only when the id is on disk AND `laptopOwned` (no sidecar or a laptop marker), not on any `onDisk`. An id the reload BLOCKED (unreadable sidecar, daemon marker) keeps today's path: an in-memory session whose writes the persister refuses. `prepareOpen` also returns early for a live or tombstoned id. Both sides still never write a laptop session's files.
- `NO_STATE`/`missingState` are KEPT: `daemon/test/serve-log-store.test.ts:926,1024-1031` and `fixtures/serve-crash-child.ts:77` still use them (the plan said drop only if no caller is left).
- `persister.readSidecar` maps an absent LOG to `absent`. The reload only asks it about ids that have a log, so this does not matter there.
- `session-owner.ts` gained `laptopOwned`, which the Files list did not name.
- The first pass had switched `serve-relay.test.ts`'s `store` to `sessionStoreDir`. Every use there is `relay.json`, which stays in `daemonStoreDir` (D1), so 3 tests were red. That churn is reverted, and the file is unchanged from `main`.

**Repro on this branch** (`.tentacle/tmp/remote-access-u0b/repro-branch.ts`: the Context repro, with the laptop log written into `sessionStoreDir` and imports from the worktree):
```
before sessions/: [ "627f1699-7b58-4855-8179-192eb65374df.jsonl" ]
after sessions/:  [ "627f1699-7b58-4855-8179-192eb65374df.jsonl" ]
after daemon/:    [ "relay.json" ]
notices: []
```

**Red / mutations** (each was reverted after the run; the src diff stats match the pre-mutation ones):
- T8 on `main`'s `logs-cmd.ts` (from `git show main:`): `(fail) … T8 …`, 26 pass / 1 fail.
- `run()` refusal off: T3 red.
- `writeFork` refusal off: T3 red (fork-into-L).
- `scan` daemon-owned skip off: T4 and `--continue` red.
- `load` filter off: T4 and `--resume` red.
- `laptopSessionStore` → `laptop: false`: both tui-sessions cases red.
- `openTuiSessions` built with `new LogSessionStore`: both tui-sessions cases red.
- `prepareOpen` check off: T5 red.
- reload `ignore` → `setAside`: T2, T2b, T5, T6 red.
- blob sweep for every id: the D6 sweep test and T2 red.
- D2 notice off: T7 red.
- Not separately shown red on `main`: T1–T7. They were written by the first pass, and the mutations above stand in for red.

**Verification run (narrow):**
- `bun test --parallel packages/daemon/test` plus client `reattach`/`foreign-turns`: 2117 pass, 1 skip (opt-in), 0 fail.
- The serve-* / tui-sessions / logs-cmd / relay / devices / attach-connect e2e / changelog files listed above: all pass.
- `bunx biome check` on `packages/{cli,daemon}/{src,test}` and the e2e file: clean.
- Not run here: the whole-repo typecheck and the full suite (the gate runs them). `tsc -p packages/cli` alone does not resolve the workspace.

## Review

*— claude-opus-5-5, 2026-11-30* · fresh context; **same model as the planner** (the executor was DeepSeek), so blind spots in the plan itself are shared.

**Verdict: APPROVE.** No HIGH or MEDIUM findings.

**Gate.** `bun run typecheck` clean. `bun run lint` clean (2889 files). `bun run test`: 22281 pass, 5 skip, 0 fail (1522 files). No skip was added by the diff. Touched files: 171 pass / 0 fail.

**Mutation (each fails, then reverted; `git status` clean afterwards):**
- `run()` re-check off → daemon T3 red.
- `prepareOpen` refusal off → T5 red.
- Blob sweep for every id → T2 and D6 red.
- `scan` daemon-owned filter off → T4 and the cli `--continue` case red.
- Reload `ignore` → `setAside` → T2, T2b, T6 red.

**Attacks tried:**
1. A laptop writer not built through the factory. Every `new LogSessionStore` in `src` is the daemon (`serve.ts:677`), a `logs` reader, or the `worker.ts:73` artifact reader. Holds.
2. A device creates a session under a laptop uid. `prepareOpen` checks `onDisk` and `laptopOwned`. An unknown id with no `create`/seed still gets `UnknownSession` (`session-host.ts:1267`). Holds.
3. The ownership flip races a laptop write. The re-check runs under `.<uid>.lock` before every op except `forget`, and in `writeFork`. `OwnerRefusedError` is re-thrown as is. Holds.
4. The tombstone pass now runs in the shared dir. `persister.remove` of a tombstoned id ignores ownership. A laptop log can be hit only through a uid collision: laptop uids are random, `connect` never kept a copy, and `delete` only tombstones registry ids. Not a finding.
5. The window between a daemon's first log and its sidecar. `--continue` may pick that session. The laptop's first save then refuses with one notice and writes nothing. This is the documented FM ("first unit"). Not a finding.

**Executor:** the code follows design 1–7. Each new guard is pinned by a test that its mutation turns red.
