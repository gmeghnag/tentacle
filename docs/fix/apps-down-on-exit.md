# fix/apps-down-on-exit — a published app is online only while its process runs

> **Status:** implementation (APPROVED — orchestrator decisions below; no owner question open)
> **Branch:** `fix/apps-down-on-exit`
> **Size:** L (split: S1–S5, one commit series each, in order) · **Blast:** load-bearing · **Suited:** Opus executes S1–S4 (signals/exit path, persistence, permission kinds), Sonnet may execute S5; mandatory fresh-context Opus review per slice group (S1 · S2+S3 · S4+S5)
> **Changelog:** `changelog.d/apps-down-on-exit.fixed.md` (one bullet: apps go offline when the TUI or `tentacle daemon` exits; one-tap Republish at the same address; keep-updated; no interstitial; apps move to `tntcl.dev` — old-domain apps go offline at the switch and Republish puts them on the new domain)

## Context

*— claude-opus-5-5, 2026-12-01*

**Problem.** Owner, 2026-12-01: «lancia il fix per le app alla chiusura della TUI, e naturalmente vale anche per tentacle daemon: se lo chiudo con ctrl+c o kill il processo non le espone più». At the Fri 27/11 demo the published page stayed visible after the local TUI was closed (Chrome, incognito too) and went offline only later — the lease lapsing (≤ 5 min), not a cache: the host sends `Cache-Control: no-store` on every response (`apps/apps-host/src/pages.ts:207`).

**New rule (owner decision; supersedes `docs/feat/session-apps-publish.md` D9 «`serve` stop: … no `DELETE`» and F14).** A page is online only while a live process runs its session. Whenever a publishing process goes away — local TUI quit by any route (`/quit`, Ctrl+C twice, window close/SIGHUP, SIGTERM) and `tentacle daemon` stopped by Ctrl+C/SIGTERM/SIGHUP — it takes its apps offline first (bounded wait ≤ 3 s, never a hang), then exits. A restart never re-exposes old apps by itself. SIGKILL / power loss / crash: only the lease bounds it.

**Owner addendum (01/12, decided), folded into slices:**
- **S1** down-on-exit everywhere (+ the shorter lease, decided below).
- **S2** persist each app's exact published bytes + record with the session (same protection as session state, per-app caps); the host lets ONLY the original key revive an id it took offline itself, at the SAME URL.
- **S3** one-tap «Republish» (one confirmation, no model turn) in TUI `/apps` and on the phone; never automatic.
- **S4** auto-sync: a new version of an already-published artifact republishes itself (same URL); the first publish ask gains «Allow & keep updated»; secrets found ⇒ re-ask; `/apps` shows «synced», can stop syncing; never another artifact/session; never auto-accepted for external callers; no viewer live refresh.
- **S5** remove the first-visit interstitial; apps domain → `tntcl.dev` (apps `https://<id>.tntcl.dev`, host pages `https://tntcl.dev`).

**Repro** (2026-12-01, worktree at `f9ffae64`; script in `.tentacle/tmp/apps-down-on-exit/repro.test.ts`, run with `bun test /Users/gmeghnag/tentacle/.tentacle/tmp/apps-down-on-exit/repro.test.ts` from the worktree). It drives the real `SessionHost` + `Connection` + fake host API (`packages/daemon/test/support/apps-host.ts`) and the real TUI signal net:

```ts
import { expect, test } from "bun:test";
import { CLOSE_SESSIONS_TIMEOUT_MS } from "../../worktrees/apps-down-on-exit/packages/client/src/remote-client.ts";
import { APPS_CLOSE_WAIT_MS } from "../../worktrees/apps-down-on-exit/packages/daemon/src/session-apps.ts";
import { appsRig } from "../../worktrees/apps-down-on-exit/packages/daemon/test/support/apps-host.ts";
import { settle } from "../../worktrees/apps-down-on-exit/packages/daemon/test/support/apps.ts";
import { installTerminalRestore } from "../../worktrees/apps-down-on-exit/packages/tui/src/terminal.ts";

test("R1 daemon stop (serve SIGTERM path: sessionHost.stopApps) DELETEs every app", async () => {
  const r = appsRig();
  const c = await r.connect();
  await c.open();
  const row = await r.publish();
  r.host.stopApps();
  await settle();
  console.log("R1 host calls after stopApps:", JSON.stringify(r.api.calls));
  expect(r.api.calls).toContain(`remove ${row.app}`);
});

test("R2 client waits at least as long as the daemon's DELETE drain before terminating the worker", () => {
  console.log("R2 CLOSE_SESSIONS_TIMEOUT_MS", CLOSE_SESSIONS_TIMEOUT_MS, "APPS_CLOSE_WAIT_MS", APPS_CLOSE_WAIT_MS);
  expect(CLOSE_SESSIONS_TIMEOUT_MS).toBeGreaterThanOrEqual(APPS_CLOSE_WAIT_MS);
});

test("R3 a TUI SIGHUP leaves time for a close before exit", () => {
  const listeners = new Map<string, (() => void)[]>();
  const order: string[] = [];
  const proc = {
    on: (e: string, l: () => void) => listeners.set(e, [...(listeners.get(e) ?? []), l]),
    off: () => {},
    exit: (code?: number) => order.push(`exit ${code}`),
  };
  installTerminalRestore(proc, () => order.push("restore"), "darwin");
  for (const l of listeners.get("SIGHUP") ?? []) l();
  console.log("R3 SIGHUP sync effects:", JSON.stringify(order));
  expect(order).not.toContain("exit 129");
});
```

Output on current code — all three red:

```
R1 host calls after stopApps: ["create"]
(fail) R1 daemon stop (serve SIGTERM path: sessionHost.stopApps) DELETEs every app
R2 CLOSE_SESSIONS_TIMEOUT_MS 1000 APPS_CLOSE_WAIT_MS 3000
(fail) R2 client waits at least as long as the daemon's DELETE drain before terminating the worker
R3 SIGHUP sync effects: ["restore","exit 129"]
(fail) R3 a TUI SIGHUP leaves time for a close before exit
 0 pass
 3 fail
```

What each shows:
- **R1 — daemon stop never DELETEs.** `serve.ts:764-766` calls `sessionHost.stopApps()` → `AppsService.stop()` (`session-apps.ts:134-137`) → `SessionApps.dispose()` (`:346-356`): timers aborted, owners released, nothing sent. On restart `restore()` re-arms a renew at once (`:216-233`, called from `hosted-session.ts:1468`) and D4 revives a lapsed one with the held bytes — the silent re-exposure the owner forbids.
- **R2 — `/quit` and Ctrl+C-twice race the worker's death.** The worker TUI's teardown is `facade.dispose()` (`main.ts:2921-2925`) → `local-runtime.ts:1601-1607`: `closeSessions()` bounded by `CLOSE_SESSIONS_TIMEOUT_MS = 1000` (`remote-client.ts:336`, `:2731-2760`), then `client.close()` and `disposeTransport` = `worker.terminate()` (`local-runtime.ts:1970`). The daemon side fires the `DELETE` in `HostedSession.close` (`hosted-session.ts:5746`) and holds the reply up to `APPS_CLOSE_WAIT_MS = 3000` (`connection.ts:1345-1350`, `session-apps.ts:163`) — but the client stops waiting at 1 s and kills the thread that owns the fetch. A host that takes > 1 s (TLS handshake on a cold connection, a slow box) never sees the `DELETE`: the demo's symptom.
- **R3 — SIGHUP/SIGTERM in the TUI exit synchronously.** `installTerminalRestore` (`tui/src/terminal.ts:83-116`, installed at `tui/src/run.tsx:157`) restores and calls `proc.exit(128+n)` in the same tick (`:96-101`): no `session/close`, no `DELETE`; the worker dies with the process. Closing the window = the page stays up for a full lease.

## Implementation

*— claude-opus-5-5, 2026-12-01*

**APPROVED** (owner delegated the details; every choice below is the recommended option; none weakens an AGENTS §7 trust rule — see «Trust check»).

### Load-bearing assumption

**The apps host already supports «offline but revivable by the same key only»: a record in state `expired` keeps its id reserved (tombstone), refuses every other key, and a `PUT` by the owner revives it at the same id.** Proven in source:
- `PUT` on a non-live, non-deleted record revives it (`apps/apps-host/src/host-core.ts:344-391`: `revive = current.state !== "live"`, `deleted` refused at `:354-356`).
- Ownership: `owned()` refuses any other key with `403 forbidden` (`host-core.ts:706-716`); ids are host-minted and never re-minted while a record (tombstones included) exists (`:770-778`).
- `retire(record, "expired")` drops the content and sets `tombstoneUntil = now + tombstoneMs` (`:673-695`), default 30 days (`limits.ts:50`); the sweep forgets the record only after that (`:567-575`).
- Visitors see the host's offline page for a non-live record (`view()`, `host-core.ts:513-515`).

So S1/S2 need ONE new host operation — «take it offline now, as if the lease lapsed» (`retire(…, "expired")`) — and no new revive path. If this were false, same-URL revive would need a new host state machine; it is not.

Second pillar (S1): **the worker's `DELETE` runs inside the worker thread, so the main thread must not terminate the worker before the daemon replied** — proven by R2 above (`local-runtime.ts:1605-1607`, `:1970`).

### Preconditions

- **Signals.** `serve` handles INT/TERM/HUP via `awaitServeShutdown` (`cli/src/serve-signals.ts:44-77`); first signal = graceful `stop()`, second = immediate exit; `main.ts:1582-1589` wires `server.stop()`. `daemon stop` sends ONE SIGTERM and waits up to `DAEMON_STOP_WAIT_MS = 15 000` (`cli/src/daemon-stop.ts:33`, `:224-237`) ≥ our 3 s. The TUI's net is `installTerminalRestore` (R3). Ctrl+C inside the TUI is Ink raw input, quitting through `useQuitClear.ts:204` `exit()` → the teardown of R2 (not a signal).
- **Serve stop order** (`cli/src/serve.ts:755-777`): MCP/browser/desktop disposed, push/live stopped, `stopApps()`, `await stopShares()`, `await persister?.stop()`, lock released. Apps must go before `persister.stop()` so the rows' last state is written.
- **Session close is awaited per request, never serializing the peer** (`connection.ts:1343-1350`, AGENTS §7 «don't serialize the RPC peer»).
- **Artifact bytes.** Worker: the laptop main keeps every presented artifact version beside the log (`keepArtifacts`, `cli/src/local-runtime.ts:1539-1541`, `:1988`; `<uid>.artifacts/<sha256>` + manifest via `LogSessionStore` `artifact` op, `daemon/src/session-log-store.ts:569-579`) and seeds them back into a resumed worker (`cli/src/worker.ts:74-85`, `:489`). `serve`: artifacts are memory only (no `artifactSeed` passed in `serve.ts`; `session-host.ts:347`, `:1956-1958`), but its store is the same `LogSessionStore` class (`serve.ts:709`), so the `artifact` op exists there.
- **Records.** `serve` keeps app records in the sidecar (`daemon-state-file.ts:93-99`, `:178-226`, v5); the worker keeps none (D8). `AppRecord` (`daemon/src/apps-records.ts`) = id, url, artifactId, version, sha256, title, publishedAt.
- **Lease timings come from the host** (`limits.ts:47-48`, returned in every lease `{leaseMs, renewAfterMs}`, `host-core.ts:661-664`); the publisher schedules on the local send time (`apps-lease.ts`). Changing the host default needs no client change except the words «within 5 minutes» (`session-apps.ts:161`, `:170`).
- **Ask options with a `choice`** have a precedent: `container_share` (secret/public) and `desktop_action` (once/lease) — `daemon/src/permission-map.ts:29-60`, `core/src/permission.ts:225-240` (`choice?: "public" | "lease"`); `app_publish` is once-only and never auto-accepted (`permission.ts:497`, `:532-542`), owner-only for external callers (`:199`).
- **Domain default** `DEFAULT_APPS_DOMAIN = "apps.tentacle.so"` (`config/src/defaults.ts:143`); host flag in `apps/apps-host/deploy/apps-host.service:26`; interstitial = `pages.warning()` (`apps-host/src/pages.ts:540-560`, live variant `:570`), gated in `server.ts:618-629` (`visitorView`, `pages.ts:143`).

### Design

#### S1 — down on exit, everywhere (+ shorter lease)

1. **Host: `POST /v1/apps/<id>/offline`** (signed like `/lease`; `routes.ts:22` regex gains `|\/offline`): `core.offline({key,id})` → owner check (`owned`), `deleted`/`expired` → ok no-op, `live` → `retire(current, "expired")` + `removeContent`/`writeRecord` effects (same as `delete`, `host-core.ts:476-493`, but revivable). Visitors get the offline page at once. A live (tunnel) app: offline also closes its tunnel (same as delete does today — executor reuses the delete effect path).
2. **Client** `AppsClient.offline(id)` beside `remove` (`apps-client.ts:142-145`); an older host answering `not_found`/`405` for the route → plain `remove(id)` (offline beats same-URL: a safety convergence, not a compat shim; the host is deployed first anyway).
3. **Daemon `SessionApps`** — three ends, one rule:
   - `stop` by the USER (`s` in `/apps`, `app_unpublish`): unchanged — `remove` → `deleted` (permanent).
   - `takeOffline()` (NEW, replaces `endAll` AND `dispose`): every live/renewing row → state `offline` (reason «the session's process stopped — Republish from /apps»), timers disarmed, op aborted, `offline(id)` fired per app; **records kept** (rows stay visible). Returns the drain promise; `drained(maxMs)` unchanged. Creates in flight: as today (offline the new id when it answers).
   - `restore(records)`: rows come back **`offline`**, NO renew, NO revive (no timer armed). One best-effort `offline(id)` per record is fired at restore: a SIGKILL'd process's leftovers go down at the next start instead of at lease end (idempotent on the host).
   - `HostedSession.close` calls `takeOffline()` (`hosted-session.ts:5746`); the `session/close` handler's bounded wait is unchanged (`connection.ts:1348-1349`).
   - `AppsService.stop()` → `async takeOffline(maxMs)`: every session's `takeOffline()`, awaited ≤ `APPS_CLOSE_WAIT_MS` together (ONE bound for the whole daemon, not per session). `SessionHost.stopApps()` becomes `async` and `serve.ts:766` awaits it **before** `stopShares`/`persister.stop()` (rows' offline state persisted).
4. **New method `session/apps_offline {sessionId} → {}`** (additive; `MethodNotFound` from an older daemon = nothing to do): the daemon runs that session's `takeOffline()` and replies after its drain (≤ 3 s). Needed because a TUI signal must take the apps down WITHOUT closing the session through every runtime (a hop at the daemon place must not close a `serve` session; a pod runtime publishes nothing, D1).
5. **Worker runtime** (`local-runtime.ts`): a dep `appsOnExit: true` set only by `startWorkerRuntime` (`local-runtime.ts:1887`, transport at `:1970`). With it, `dispose()` calls `closeSessions(APPS_EXIT_WAIT_MS)` (= `APPS_CLOSE_WAIT_MS + 500`, the daemon's bound plus the reply's margin) instead of the 1 s default; other runtimes unchanged. New `LocalRuntime.appsOffline?(maxMs)` (worker only): `session/apps_offline` for each of its live sessions, bounded, never rejects. The hop facade forwards `appsOffline` to its WORKER runtime only (whatever the current place).
   `APPS_CLOSE_WAIT_MS` moves to `@tentacle/protocol` (beside `APPS_MAX_APP_BYTES_DEFAULT`) so client and daemon share ONE number.
6. **TUI signal net** (`tui/src/terminal.ts`): `installTerminalRestore(proc, restore, platform, beforeExit?)`. With `beforeExit`, the first stop signal runs `beforeExit()` raced against `APPS_EXIT_WAIT_MS` **while Ink still owns the terminal** (nothing is written raw — the RPC writes nothing to stdout; AGENTS §7 terminal rule), THEN `restore()` + `exit(128+n)`; a second signal during the wait restores and exits at once (same contract as `serve-signals.ts`). The pure decision (first/second signal, bound) lives in `terminal.ts` and is unit-tested with the fake `ProcessLike`. `startTui` takes `onStopSignal?: () => Promise<void>`; `main.ts` passes `() => facade.appsOffline?.(APPS_CLOSE_WAIT_MS) ?? Promise.resolve()` for the local TUI (`main.ts:~2905`). Exit nets (`--rm` children) still run: we still end in `proc.exit`.
7. **Lease 5 min → 2 min, renew 60 s → 30 s** (decision D-L below): `limits.ts:47-48`; the words «within 5 minutes» become «within 2 minutes» (`session-apps.ts:161`, `:170`, `apps-client.ts`/`key-docs.ts` where they say it), `docs/guide/apps.md`, ops runbook.
8. **Quit warning words** (`tui/src/apps-view.ts:33-36`): «quitting takes N live app(s) offline — Republish from /apps after you resume» (the second half lands with S3).

#### S2 — persist the content; revive the same URL

1. **One record type, in protocol:** `AppRecordSchema` (rules of `apps-records.ts:parseOne` moved, + optional `sync: boolean` for S4) in `@tentacle/protocol`; `apps-records.ts` uses it (sidecar), so do the log entry and the open seed below.
2. **`serve`: bytes persisted.** On every successful create/update/revive the hosted session enqueues the store's `artifact` op for exactly the published `(meta, bytes)` (`session-log-store.ts:569-579`, under the session lock, in its queue). `serve` gets `artifactSeed` from its OWN store dir (the `laptopSeedFrom` function, renamed `storeSeedFrom`, `worker.ts:74`), so a reloaded session's `bytesOf(sha)` finds them. Bounded: only published versions (≤ 10 MiB each, D13); the dir is removed with the session (`session-log-store.ts:1175-1177`). Trusted: `serve` writes only its own sessions (writer class, AGENTS §7).
3. **Worker: records persisted on the laptop.** A new NON-critical session-log entry `apps` (`{ type: "apps", apps: AppRecord[] }`, the full list, last wins), appended by the hosted session's log on every record change. The laptop client persists it **only from the worker runtime** (`keepArtifacts === true`, the existing trusted-runtime flag; any other runtime's `apps` entry is dropped, like a pod's unknown entry) and on `--resume` seeds it back through a new optional `session/open` param `apps` (strip schema, additive), which the worker passes to `restore()` (offline rows). Bytes are already on the laptop (`keepArtifacts`) and seeded back (`worker.ts:489`). An older build reading the log skips the entry (non-critical): nothing is lost but the offline rows.
   `serve` keeps its sidecar `apps` (D8) as its source of truth and ALSO carries the entry in its log (one write path in `HostedSession`); on reload it reads the sidecar (written after the log — AGENTS §7 order).
4. **`session/app_republish {sessionId, app} → {ok, row?, reason?}`** (additive method). Daemon: the record's bytes via `bytesOf(record.sha256)`; sha re-checked; `api.update(app, bytes)` (the host's revive `PUT`) → row `up`, timers armed, `apps` update. Never a create: same id or nothing. Refusals in words: bytes gone («present it again and publish»), `not_found`/`deleted` («the address is gone — ask to publish again»), `forbidden`/`taken_down` (as today). No ask: the request IS the user's one confirmation (raised by the UI, S3), the bytes are the ones already approved (D4's «same sha revives without a new ask»). A domain change (S5): the lease answer's URL is checked against the CURRENT domain and the record's url updated.
5. Host: nothing more (load-bearing assumption). Tombstone window: the existing `tombstoneMs` (30 d).

#### S3 — one-tap Republish (TUI + phone)

- Pure view-model: `apps-view.ts` (TUI) / `session-info.ts` (mobile) gain `offline` state words and an action per row: live → «Stop»; offline → «Republish» + «Remove» (Remove = `app_unpublish`, permanent). One confirmation each («Republish "<title>" at <url>?»), then `session/app_republish`. The result's reason shows inline (UI empty-action standard).
- TUI: `/apps` key `r` (republish) beside `s`; status segment counts offline as «N apps offline». Phone: the existing Apps section row style (title, URL, state, Copy, Stop) — «Republish» takes «Stop»'s place on an offline row: no new visual pattern, so no mockup round (D-M).
- Client: `RemoteSession.republishApp(app)` beside `unpublishApp`; `appStateOf` maps `offline` (unknown still → `unknown`, D12).

#### S4 — keep a published app in sync

- Ask: `permissionOptions` for `app_publish` **kind create** gains `APP_SYNC_OPTION` «Allow & keep updated» (kind `allow_once`, AFTER «Allow once» so a lock-screen Approve stays the one-shot); `PermissionResponse.choice` gains `"sync"`; surfaces render it like `container_share`'s two allows (TUI + phone). The record gets `sync: true`.
- Trigger: the `present` tool (`packages/tools/src/present.ts`) after storing a new version calls `appsLink.onNewVersion(meta, ctx)`: no LIVE record for that `artifactId` in THIS session → nothing (an offline app is never republished by itself); `sync && findings.length === 0` → `update` (no ask); otherwise → the `app_publish` ask (kind update, findings shown) raised inside the `present` call, then `update`. The `present` result text ends with «updated app <url>» (or the refusal). No viewer refresh.
- `/apps` and the phone row show «synced»; action «Stop syncing» → `session/app_sync {app, sync:false}` (additive method; record rewritten). Stop (unpublish) ends both.
- Never: another artifact, another session (records are per session), external callers (`app_publish` stays owner-only + never auto-accepted, `permission.ts:199`, `:497`).

#### S5 — no interstitial; `tntcl.dev`

- Host: drop `pages.warning` + `FRAME_PATH` + `visitorView` (`server.ts:618-629`, `pages.ts:143`, `:540-575`): an `app` view serves the content top-level with `appResponseHeaders()` (strict CSP unchanged). Live tunnels likewise (same «published by a tentacle user» page). Report/abuse/takedown pages stay.
- Domain: `DEFAULT_APPS_DOMAIN = "tntcl.dev"`; `apps-host.service --domain tntcl.dev`; `Caddyfile.apps` names (`tntcl.dev`, `*.tntcl.dev`); `deploy.test.ts`; `apps-host/src/main.ts:47` help; `docs/guide/apps.md`, `docs/guide/configuration.md`, `docs/ops/apps-host-deploy.md`, session-apps docs; protocol/config test fixtures (`grep -rn apps.tentacle.so`). The orchestrator does DNS/Caddy/certs and **keeps the host's data dir** across the switch (ids survive ⇒ S3 Republish revives the same id on the new domain).

### Orchestrator decisions

| # | Decision | Chosen | Why (alternative rejected) |
|---|---|---|---|
| D-L | Lease | **2 min, renew every 30 s** (host default, implemented in S1) | Measured cost is small: per key ≤ 5 apps × 2 renews/min = 10 signed req/min vs the 60/min cap (`limits.ts:27`); host worst case 2000 apps × 2/min ≈ 67 req/s of small signed POSTs; nonces per app per 5-min skew window = 10 ≤ `reservedNoncesPerApp` 20 (`:37`). Network-flap tolerance = 90 s of retries (backoff 1…60 s, ~6 tries). Laptop sleep > 2 min ⇒ offline, which IS the new rule (no live process), and on wake the D4 revive restores it with no ask — and since S2 always holds the bytes, that revive always works. Gain: SIGKILL/crash exposure 5 → 2 min. Kept above 1 min so one missed renew never lapses. |
| D-O | Offline op | New `POST …/offline` = `retire("expired")` | Reuses the host's revive path unchanged; a query flag on `DELETE` would overload a permanent operation. |
| D-K | Who keeps an id revivable | quit/close/stop/restart ⇒ offline (revivable); user Stop ⇒ deleted (permanent) | The user's Stop is an explicit «gone»; a process ending is not. |
| D-T | Reservation window | Existing `tombstoneMs` (30 d), not a new 7 d | A lapsed app is already revivable 30 d by its key; a shorter window for a CLEAN stop than for a crash would be backwards. |
| D-R | Restore | offline + one best-effort `offline` per record | Never re-exposes; also cuts a SIGKILL'd leftover at next start. |
| D-W | Worker records | Non-critical log entry `apps`, persisted from the worker runtime only, seeded by `session/open{apps}` | One laptop store, one lock, existing replication path; non-critical ⇒ older builds skip. (A sidecar on the laptop would flip writer class — forbidden.) |
| D-S | `serve` bytes | Store's existing `artifact` op + `artifactSeed` from its own dir | Same on-disk format as the laptop, under the session lock, removed with the session. |
| D-1 | Signal path | `session/apps_offline` method, worker runtime only | Closing sessions on a signal would close a `serve` session at the daemon place and changes save semantics; the new method only does what the rule says. |
| D-B | Exit bound | `APPS_CLOSE_WAIT_MS` (3 s) shared in protocol; client waits +500 ms | One number for both ends (R2 was two). |
| D-M | Phone UI | Reuse the Apps row; «Republish» replaces «Stop» on offline rows | No new visual pattern ⇒ no mockup round; any NEW element goes through the kit with ≥ 2 variants. |
| D-P | Protocol | All additive (2 methods S1/S2, 1 S4, open param, log entry, option/choice); no `protocol.d/` note | Strip schemas, `MethodNotFound` handled, display `state` is a free string (D12). If execution finds a break, write the note then. |
| D-I | Interstitial | Removed for static AND live apps | The owner's sentence names the page both share. |

### Trust check (AGENTS §7)

- Pods publish nothing (D1); the laptop persists `apps` entries and seeds them ONLY for the worker runtime — a pod's `apps` entry is never written, never seeded. Republish uploads only laptop/serve-held bytes whose sha equals the record's.
- No new auto-approval: `app_publish` stays never-auto-accepted and owner-only; «keep updated» is the owner's explicit choice for one artifact in one session and re-asks on any secret finding.
- Single broker untouched (the S4 ask is raised inside the `present` tool call through the session's existing broker).
- Terminal: the signal wait writes nothing; restore still runs before exit.
- Persistence: AGENTS §7's bullet gains one clause in this branch — «and the published-app records of a WORKER session (non-critical `apps` entry)» — an extension the owner decided (addendum), not a relaxation.

### Files

Dependency order. **S1:** `apps/apps-host/src/routes.ts`, `host-core.ts` (`offline`), `server.ts` (dispatch), `limits.ts`; `packages/protocol` (`APPS_CLOSE_WAIT_MS`, `Method.AppsOffline` + schemas, `methods.ts`); `packages/daemon/src/apps-client.ts`, `session-apps.ts`, `hosted-session.ts` (`close`, `appsOffline`), `session-host.ts` (`stopApps` async), `connection.ts` (handler); `packages/client/src/remote-client.ts` (`appsOffline`); `packages/cli/src/local-runtime.ts`, `hop-runtime.ts`, `serve.ts:766`, `main.ts` (pass `onStopSignal`); `packages/tui/src/terminal.ts`, `run.tsx`, `apps-view.ts`; docs `session-apps-publish.md` (D9/F14/F4/F5 rewritten to the new rule), `docs/guide/apps.md`.
**S2:** `packages/protocol` (`AppRecordSchema`, log entry `apps`, `OpenParams.apps`, `Method.AppRepublish`); `daemon/src/apps-records.ts`, `session-log.ts` (entry), `session-apps.ts` (`republish`), `hosted-session.ts` (persist bytes, entry, open seed), `session-host.ts`; `cli/src/serve.ts` (`artifactSeed`), `worker.ts` (`storeSeedFrom`); `client/src` (log validation + worker-only persist + resume seed), `cli/src/main.ts`/`local-runtime.ts` (resume plumbing).
**S3:** `client/src/remote-session.ts`; `tui/src/apps-view.ts`, `panels/apps.ts`, `keys/*`, `usePanels.ts`; `apps/mobile/src/session-info.ts`, `session-info-controller.ts` + its view.
**S4:** `core/src/permission.ts` (`choice: "sync"`), `daemon/src/permission-map.ts`, `session-apps.ts`, `tools/src/present.ts`, `core/src/apps.ts` (`AppsLink.onNewVersion`); protocol `Method.AppSync`; client permission mapping; TUI ask + `/apps`; mobile ask + row.
**S5:** `apps/apps-host/src/pages.ts`, `server.ts`, `deploy/*`, `test/deploy.test.ts`; `config/src/defaults.ts`; docs + fixtures; `changelog.d/apps-down-on-exit.fixed.md`.

### Failure modes

| # | Case | Convergence |
|---|---|---|
| F1 | Host unreachable at exit | `offline` times out inside the 3 s bound; exit proceeds; page lapses within one lease (2 min). Row persisted offline either way. |
| F2 | Host slow (> 1 s, < 3 s) | Waited (R2 fixed). |
| F3 | Second Ctrl+C / signal during the wait | Immediate restore + exit (same as `serve`); lease bounds it. |
| F4 | SIGKILL / crash / power | Lease (2 min); next start's restore fires `offline` for each record at once. |
| F5 | Create in flight at exit | As today: when it answers, the new id is taken offline; counted in the drain. |
| F6 | `/quit` while the hop is at the daemon place | Only DETACHES (RA6′ D7); the serve keeps running ⇒ its apps stay up (correct: a live process runs them). The worker's own sessions (if any) go offline. |
| F7 | Older host without `/offline` | Fallback `DELETE` (offline wins; same-URL lost for that app — stated). |
| F8 | Republish: bytes evicted/missing | Refused with words; nothing uploaded. Bytes ≠ record sha ⇒ refused. |
| F9 | Republish: id forgotten (> 30 d), deleted or taken down | Refused («address is gone» / operator reason); never a silent create. |
| F10 | Republish over the 5-app key cap | Host `cap_reached` ⇒ words (existing mapping). |
| F11 | Two clients tap Republish at once | One op per app (existing `begin`); the second sees `up` and gets «already live». |
| F12 | Pod session log carries an `apps` entry | Dropped by the laptop (not the worker runtime); never seeded. |
| F13 | Older build reads a log with `apps` | Non-critical ⇒ skipped (no offline rows there; nothing exposed). |
| F14 | Keep-updated + secret in new version | Re-ask with findings; Deny ⇒ app stays at the previous version, `present` result says so. |
| F15 | New version while the app is offline | Nothing published (no auto republish without the tap). |
| F16 | Domain switched | Old-domain renewals fail ⇒ down within a lease; Republish revives the same id on `tntcl.dev` (data dir kept); record url rewritten. |
| F17 | Laptop sleep > 2 min | Offline during sleep; on wake `410 expired` ⇒ D4 revive with the held bytes (no ask). |

### Tests

Red first (§9), each on the property, not an import:
- **S1** `daemon/test/apps-connection.test.ts`: daemon stop (`host.stopApps()` awaited) ⇒ `offline <id>` call before it resolves; bounded at 3 s with a hanging host (manual `Clock`); restore ⇒ rows `offline`, NO `renew`, one `offline` call per record (R1 red today). `daemon/test/session-apps.test.ts`: user Stop still `remove`; close ⇒ `offline`, records kept.
  `apps-host/test/host-core.test.ts`: `offline` ⇒ view offline; same key `PUT` revives same id; other key `forbidden`; `deleted` not revivable; tombstone sweep. `server.test.ts`: signed route.
  `client`/`cli` `local-runtime` test with an in-process daemon whose `offline` takes 2 s: the worker runtime's `dispose()` resolves only after the host saw it (R2 red today); non-worker runtimes keep the 1 s bound.
  `tui/test/terminal.test.ts`: with `beforeExit`, SIGHUP/SIGTERM ⇒ `beforeExit` starts before `restore`/`exit`; a hanging `beforeExit` ⇒ exit at the bound; a second signal ⇒ immediate exit (R3 red today).
  **E2E (owner's ask):** `packages/cli/test/apps-exit.test.ts` — a REAL local apps-host (`apps/apps-host/test/support/serve.ts`) + `startWorkerRuntime` (worker thread) with the host's `baseUrl`, one published app: (a) teardown, (b) the signal hook through an injected `ProcessLike` — assert the host's record is offline BEFORE `exit` is called; and `startDaemon` + `awaitServeShutdown` with an injected `SignalHost` emitting SIGTERM — record offline before `done`. Poll with `until` (no sleeps); host port `0` bound for real.
  Mutation: revert `serve.ts:766` to non-awaited / restore the 1 s bound ⇒ the E2E fails.
- **S2** sidecar + log entry round-trip with `sync`; serve restart ⇒ bytes seeded, `app_republish` ⇒ `update` with the same sha, same id; worker `--resume` seeds `apps` only from the worker runtime (a pod runtime's entry dropped — red without the gate); every F8–F11 refusal.
- **S3** pure view-model tests (`apps-view.test.ts`, mobile `session-info` test): offline row ⇒ Republish/Remove, confirm text; TUI frame via `ink-testing-library` for `/apps` `r`.
- **S4** `permission-map` options for create vs update; `present` of v2: sync ⇒ `update` no ask; sync + secret ⇒ ask; no sync ⇒ ask; offline ⇒ nothing; other artifact ⇒ nothing; external caller never auto-answered.
- **S5** `server.test.ts`: top-level GET serves content (no warning page) with the strict CSP header; `deploy.test.ts` domain; config default test.
- Gate per slice: narrow files while iterating; `bun run check` before each review.

## Execution

*— claude-sonnet-5-5, 2026-12-01*

**Reviewer note.** The header suggests Opus for S1–S4; one Sonnet run executed S1–S5. The fresh-context Opus reviews are still due (S1 · S2+S3 · S4+S5).

**Load-bearing check: holds.** `reserveUpdate` revives any non-live, non-`deleted` record; `owned()` answers `403` to another key; `mint()` skips every held id; `retire("expired")` sets `tombstoneUntil`, and only the sweep past it forgets the record; `view()` shows a non-live record as offline. `host-core.test.ts` 40/40 on the base commit.

**Repro on the base commit** (`e615e35d`, the script in Context): `0 pass, 3 fail` (R1 calls `["create"]`; R2 `1000` vs `3000`; R3 `["restore","exit 129"]`). The script names the old `DELETE` and the old constant, so the green evidence is `cli/test/apps-exit.test.ts`.

### As built

| Slice | State | What |
|---|---|---|
| S1 | DONE | `POST /v1/apps/<id>/offline` (`host-core.ts`, `routes.ts`, `server.ts`); lease 2 min / 30 s; `AppsClient.offline` with the `DELETE` fallback; `SessionApps.takeOffline` replaces `endAll`/`dispose`; restore = offline rows + one `offline` each; `session/apps_offline`; worker `appsOnExit` close bound; hop facade `appsOffline`; `serve` awaits `stopApps()`; TUI signal net with a bounded `beforeExit` |
| S2 | DONE | `AppRecordSchema`; non-critical `apps` log entry; `session/open{apps}` (worker host only, `acceptsAppsSeed`); `session/app_republish` (owner clients only); `serve` keeps published bytes and seeds them (`storeSeedFrom`); laptop writes and sends records for the worker runtime only |
| S3 | DONE (phone pixels unverified) | `/apps` `r` / `s` with a `y` confirmation; «N apps offline»; quit warning; phone Republish / Remove with an alert |
| S4 | DONE (phone pixels unverified) | `APP_SYNC_OPTION`, `choice: "sync"`, `appSync`; `AppsLink.onNewVersion`; `followingPresent` wraps `present` on the session's one broker; `session/app_sync` (can only stop); «synced» / `u` / «Stop syncing» |
| S5 | DONE | no warning page, framed copy, dialog script or QR code; live gate: top-level navigation and metadata-less `GET` reach the app; `tntcl.dev` in code, deploy files, runbook, guides, fixtures |

No `protocol.d/` note (all additive). `protocol.json` regenerated. `AGENTS.md` §7 gained the planned persistence clause. `scripts/test/posix-only.test.ts` pins updated.

### Drift from the Implementation, and why

1. **The plan missed a preemption (verified, fixed).** `exec/process-group.ts` installs `SIGHUP`/`SIGTERM` listeners that call `process.exit` at once, as soon as one shell command has run on the main thread. Repro (`awaitServeShutdown` with a 300 ms stop + `trackGroup`, then the signal): `stop: began` → `exit 143` / `exit 129`, the stop never finished. So `daemon stop` and a TUI hang-up skipped the new wait. Fix: `holdSignalExit()`; held by `awaitServeShutdown` and by the local TUI (`main.ts`); the net still exits when nobody else listens. Test: `cli/test/signal-owner.test.ts` (real processes). **Not fixed:** `relay.ts` and `pod-resident.ts` have the same pre-existing preemption (no apps there).
2. **A closed window killed the process mid-wait (verified, fixed).** Real pty, real Ink: an unhandled stdout `EIO` ended the process after 12–19 ms (`work started` → `exit 0`). Fix: `installTerminalRestore` takes the terminal streams; their error is a hang-up, and that hang-up's own `SIGHUP` is not a second signal. After: `work started`, `work done`, `exit 129` at 1.5 s. Its signature is `(proc, restore, platform, beforeExit?, {waitMs?, terminal?})`.
3. `main.ts` passes `APPS_EXIT_WAIT_MS` (not `APPS_CLOSE_WAIT_MS`) to `appsOffline`, per D-B (the asking end waits the margin). The TUI imports it through `@tentacle/client` (`tui` has no protocol dependency).
4. `takeOffline` also converts `down` rows and sends `offline` for every row not `removed`. After it the session publishes, stops and republishes nothing («the session ended»).
5. An `offline` row arms nothing: a failed update or republish over it never starts a renew (which would revive it), and an upload waits for the `offline` sent at restore. `leaseStep` pins both.
6. `TENTACLE_APPS_URL` (loopback only, already used by shares) now also points the publisher: the seam the end-to-end test needs.
7. The «url names this app» rule is in `parseAppRecords`, not the zod schema (the JSON Schema export refuses refinements). `ARTIFACT_ID_RE` moved to a leaf `artifact-id.ts` (import cycle).
8. Bytes are kept on create, update (republish and the lapse revival reuse bytes already kept).
9. Quit warning is shortened to one row: «quitting takes 1 live app offline (Republish: /apps) — quit? (y/N)».
10. TUI: a live app's `s` stays immediate; the one confirmation is on Republish and Remove. Phone keeps Copy and puts Republish + Remove where Stop was.
11. `onNewVersion` returns `{ok, prepared, sync}`; the ask and the upload live in the tool layer. The same bytes presented again do nothing.

### Failure-mode tests

F1/F2 `apps-connection` (3 s bound), `apps-runtime` (2 s host) · F3 `terminal.test` · F4 `apps-session` (killed daemon) · F5 `session-apps` (create in flight) · F6 `session-hop` (facade) · F7 `apps-client` · F8–F11 `apps-republish` · F12 `apps-resume` · F13 `apps-publish-wire` (non-critical) · F14/F15 `app-sync`, `session-apps` · F16 `apps-republish` (new domain) · F17 unchanged D4 path (`session-apps`).

### Mutations (each applied, run, restored)

All red as required: M1 `serve` stop not awaited (the `serve` E2E) · M2 1 s close bound (2) · M3 net ignores `beforeExit` (5) · M4 `serve` holds no signals (2) · M5 restore renews (7) · M6 `takeOffline` sends nothing (12) · M7 offline deletes (4) · M8 failed update arms a renew (1) · M9 upload overtakes restore's offline (1) · M10 laptop writes any runtime's entry (1) · M11 records sent to any runtime (1) · M12 no save on idle change (1) · M13 any host takes `open{apps}` (1) · M14 no sha check (1) · M15 bytes not kept (1) · M16 double tap (1) · M17 records not logged (3) · M18 `serve` not seeded (E2E) · M19 secrets sync silently (1) · M20 new version never asks (3) · M21 offline app follows (1) · M22 sync option first (1) · M23 republish without asking (2) · M24 any key confirms (2) · M25 phone keeps Stop offline (1) · M26 client drops the sync choice (2) · M27 warning gate back (1) · M28 gate open to all (1) · M29 no CSP (2) · M30 net ignores holds (4) · M31/M34 terminal error not a hang-up (2, after strengthening the unit test, which M31 first showed too weak) · M32 no old-host fallback (3) · M33 `main.ts` drops `onStopSignal` (1).

S2's daemon tests were written with the code, not before it: M13–M17 are their evidence. S1, S3 and S4 tests were run red first (some S3/S4 pure tests red on a missing export).

### Gate

Mine (the full gate is the orchestrator's script): the covering files, parallel, **5828 pass, 2 skip, 0 fail** (405 files); `apps/mobile/test` 6302/0 before the last non-mobile edits; `apps/apps-host/test` 232/0; `tsc -p apps/mobile` and `-p apps/apps-host` clean; `biome check packages apps` clean. Root `tsc` not run. One process breach: a serial run over most test directories was started by mistake and stopped before it finished.

### Unverified / for the owner and orchestrator

- No simulator run: no e2e flow publishes an app, so the phone's new buttons and alerts are unseen.
- `tntcl.dev` DNS, certificate, Caddy and the host deploy (host **before** clients; keep its data dir). The runbook still describes the DNS provider of the old box.
- An app's only report link was on the removed warning page: visitors now find `/report` on the apex.
- The publish ask still says «until this session ends» (true or stricter in practice).
- Debt: `offline` refused `conflict` while the host is still writing that app is not retried (lease bounds it, 2 min); a hop to a pod drops the laptop file's `apps` entry (offline rows lost); a `/remote-control` adopt does not carry the records to `serve`; a signal during the `/quit` teardown itself exits at once; a deleted session's apps go offline (reserved 30 days), not `DELETE`d; the `uqr` dependency of `apps-host` is now unused.

### Fix round 1

*— claude-sonnet-5-5, 2026-12-01*

**Finding 1 (MEDIUM): FIXED.** Cause: `main.ts` held SIGHUP/SIGTERM for the whole `runSessionTui`, longer than the TUI's handler lived. Now the hold is **per mount** (`owningSignals` around each `startTui`), released when the mount settles; `startTui` removes its handler in the `finally` just before. This also covers the gaps between mounts. No new dependency or TUI option (a hold inside `installTerminalRestore` would have given `tui` a new `@tentacle/exec` dependency). With this, the debt line «a signal during the `/quit` teardown itself exits at once» is true for SIGHUP/SIGTERM after a shell command ran (the case tested).

**Test:** `cli/test/signal-owner-main.test.ts` runs the real `main` in a real process (fake worker; fake `startTui` using the real `installTerminalRestore`), with a tracked shell job and a third-party signal listener. Pinned in `scripts/test/posix-only.test.ts`.

Red before the fix (SIGTERM and SIGHUP in the quit teardown):

```
-   "code": 143,          (SIGHUP: 129)
+   "code": 0,
    "log": [
+     "survived",
      "exit",
 2 pass
 2 fail
```

Mutations on `main.ts` (each applied, run, restored byte for byte):

```
N1 never released (round-1 bug) → 2 fail (both "quit teardown"), 2 pass
N2 no hold at all → 2 fail (both "while mounted"), 2 pass
N3 released before the mount settles → 2 fail (both "while mounted"), 2 pass
```

Green: the new test, `signal-owner`, `apps-exit`, `main`, `serve-signal-record`, the three `tui` terminal files, `exec/test` and `posix-only`: **358 pass, 0 fail** (18 files); `biome check` clean on the changed files. Typecheck and the full gate are the orchestrator's script. No mobile code changed, so no simulator run.

**Unverified:** the test's `startTui` is a fake, so real Ink on a real pty was not re-run. To check: in the TUI run one shell command, `/quit`, and send SIGTERM during a stalled teardown; the process must exit.

## Review

*(empty — fresh-context Opus review per slice group)*

### Review round 1 — S1–S5 (fresh context)

*— claude-opus-5-5, 2026-12-01* (same model family as the planner; a different context from the executor)

**Verdict: REQUEST-CHANGES** (one MEDIUM).

**Findings**
1. **MEDIUM — the held shell-job net swallows SIGTERM/SIGHUP once the TUI's own handler is gone.** `packages/cli/src/main.ts:2866` holds the signals for the whole `runSessionTui`, including `facade.dispose()` after Ink unmounted (and between mounts), but the TUI's handler (`installTerminalRestore`) is removed in `startTui`'s `finally`. `netExit` (`packages/exec/src/process-group.ts:186`) then sees `holds > 0 && listenerCount > 1` because of Ink's `restore-cursor` → `signal-exit` listener, which never exits while another listener exists. Repro (`.tentacle/tmp/apps-down-on-exit/hold-repro.ts`: a signal-exit listener + `trackGroup` + SIGTERM to self): without the hold `exit 143`; with the hold `SURVIVED SIGTERM`. Effect: a SIGTERM or a closed window during the quit teardown is ignored, and a stalled dispose cannot be killed by SIGTERM/SIGHUP any more (it could on `main`). Fix idea: tie the hold to the TUI handler's own lifetime (take it in `installTerminalRestore` when `beforeExit` is given, release it in its teardown), or have the net check for a registered *owner* handler instead of "any other listener". Add a test with a third-party listener present.

**Gate:** `bun run typecheck` clean; `bun run lint` clean (3043 files). `bun run test`, two runs: 23690 pass / 2 fail, then 23683 pass / 9 fail. Every failure is in `apps/mobile/test/e2e-remote.test.ts` (real `sh`) or `packages/docker` `sshDialer` (real processes, 4–20 s timeouts). Neither file is touched by this diff, and each passes alone (48/0, 224/0), so these are load flakes. There are 16 skips, and the diff adds no `skip`. Touched signal/sync files: 34/0. Simulator e2e was not run: no flow publishes an app, so the phone buttons are still unseen.

**Mutations (mine, each reverted, tree clean afterwards):** laptop writes `apps` entries for any runtime (`local-runtime.ts` filter) → `apps-resume` red (1). `SessionHost` takes `open{apps}` on any host (`acceptsAppsSeed` gate dropped) → `apps-session` "every other host ignores it" red (1).

**Attacks tried**
- The tombstones that offline leaves behind no longer count toward the 5-app cap. Holds: `host-core.ts:762` counts only `live` records.
- A pod or `connect` runtime sends or writes `apps` records. Blocked on the laptop at both ends: the `keepArtifacts` filter and seed, plus the daemon's `acceptsAppsSeed`.
- `app_republish` from a non-owner principal is refused (`connection.ts`, device/token only), and republish never creates a new app: `putAgain` uses only `update`.
- An offline row that gets a failed update or republish never arms a renew (`leaseStep` offline → stop; `update` guard).
- `serve` stop: `stopApps` is awaited before `stopShares`/`persister.stop`, with one shared 3 s bound.
- Superseded segments: `lastApps` reads only the current segment, so an app that was stopped and then compacted is not brought back.
- Held signals: finding 1.

**Holds:** the load-bearing host premise (`offline` = `retire("expired")`, revive with the same key, `403` for another key). The single broker is untouched (the S4 ask goes through `permissions.request`). Nothing is written to the terminal during the signal wait. The protocol changes are additive.

**Executor behaviour:** a thorough job with honest notes on debt and on drift. The process-group preemption it found was real, but its fix (the hold) is exactly what creates finding 1.

### Round 2

*— claude-opus-5-5, 2026-12-01*

**Verdict: PASS.** Finding 1 is fixed. `main.ts` now holds the signals once per mount (`owningSignals`) and releases them when the mount settles, so the quit teardown is no longer deaf to SIGTERM/SIGHUP.

**Mutation checks** (each reverted afterwards; the tree is clean):
- Holding the signals for the whole run makes the 2 "quit teardown … exits" cases of `signal-owner-main.test.ts` fail.
- Taking no hold at all makes the 2 "while mounted: apps offline before exit" cases fail.

With the fix in place, `signal-owner-main` + `signal-owner` + `main.test` pass 142/0. Typecheck is clean, and lint is clean (3044 files).

**LOW, not blocking:** the hold starts slightly before `startTui` installs its handler (its pre-mount setup). In that window a signal on a second or later mount is held off by the same mechanism as finding 1, but the window is only that setup step.
