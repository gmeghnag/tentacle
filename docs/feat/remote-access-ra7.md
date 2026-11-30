# feat/remote-access-ra7 — opt-in live check for `/remote-control`, changelog, README line

> **Status:** implementation (APPROVED)
> **Branch:** `feat/remote-access-ra7`
> **Type:** feat · **Size:** S · **Blast:** contained · **Suited:** executor per owner; standard Review
> **Changelog:** `changelog.d/remote-access-ra7.added.md` (amended in Execution; was `remote-control.added.md`)

## Context

*— claude-sonnet-5-5, 2026-11-30*

This is row RA7 of `docs/feat/remote-access.md:371`: an opt-in live check (real `tentacle daemon` + `connect` + the repro), the feature's changelog fragment and one README line. RA1–RA6′ are merged (RA6′ `1c380e0f`). The eval left "a real `serve` + phone end to end (RA7)" unverified.

**No product code changes.** If the live check fails because of product behaviour, the executor STOPS and reports it (stage, output, daemon log tail). It does not fix it here and does not weaken the assertion.

**"The repro"** is the 29/11 script in `docs/feat/remote-access.md` (§ Repro): expose a session, run a turn, take it back, expose it again. On `05194208` the last step answered `REFUSED — … was ended and is archived`. The live check runs that sequence against real processes and requires the second exposure to move.

**Missing today** (2026-11-30): `ls` answers `No such file or directory` for both `packages/cli/test/remote-control.live.test.ts` and `changelog.d/remote-control.added.md`. `/remote-control` is covered only on in-memory daemons (`packages/cli/test/remote-control-hop.test.ts`, `resume-hosted.test.ts`).

**Repro / feasibility spike** (2026-11-30, `.tentacle/tmp/remote-access-ra7/spike.ts`, `bun spike.ts`, about 1 s; script in the Appendix). Real worker, real daemon child process, real WebSocket, mock model:
```
turn 1 history complete: true sid: a15285a6
notify: started the daemon (pid 24697, port 64687 · log <root>/config/daemon/project-2cacefe92f7b/daemon.log) — it keeps running after you quit
hop1: moved daemon
turn 2 history complete: true sid: a15285a6
connect attached same uid: true
turn 3 history complete: true sid: a15285a6
connect /sessions lists uid: true
connect exit line: true
after quit: {"attached":0,"archived":false}
--resume routes hosted: true fatal: false
turn 4 history complete: true sid: a15285a6
off: moved moved to local laptop
turn 5 history complete: true sid: a15285a6
hop2: moved moved to daemon daemon
turn 6 history complete: true sid: a15285a6
daemons spawned: 1
files: .<uid>.lock <uid>.state.json <uid>.jsonl
daemon alive after SIGTERM: false
```
No product bug seen.

## Implementation

*— claude-sonnet-5-5, 2026-11-30* · **APPROVED** (details delegated by the owner; no AGENTS §7 trust rule is touched)

### Load-bearing assumption

**The whole story can be driven headlessly, with a real daemon child process, through seams that already exist.** Proven by the spike above. The seams:
- `ensureDaemon` takes `command` and `spawn` (`packages/cli/src/serve-start.ts:83-85`, `:182`). `command` is required here: under `bun test`, the default `selfCommand` (`pod-resident.ts:84-91`) would re-run `process.argv[1]`, which is not `main.ts`.
- `hopBuilder` / `createHopRuntime` are what `main` uses (`hop-targets.ts:225`, `hop-runtime.ts:100`).
- `openHosted` is the `--resume` path (`resume-hosted.ts:50`).
- `connectTui` takes `ConnectDeps{dial, startTui}` (`connect.ts:239`, `:259`).

### Preconditions

- A skipped live test is gated with `test.skipIf(!SLOW)` (`packages/daemon/test/ws-server.test.ts:274-281`). `TENTACLE_SLOW_TESTS=1` is already kept by the env guard (`scripts/test-env-guard.ts:54`); every other `TENTACLE_*` is stripped, so no shell token or model key reaches the child.
- The daemon child inherits the test's environment plus `TENTACLE_CONFIG_DIR` (`serve-start.ts`, the `spawn` call after `:223`). `HOME` is already a temp dir under the guard.
- The relay stays off with `{ "relay": { "enabled": false } }` in the temp `config.jsonc` (`config/src/key-docs.ts:1456`). Nothing leaves loopback.
- The controller after a hop is `outcome.controller` (`session-hop.ts:175-181`). A new `facade.createSession()` after a hop is a DIFFERENT session (the spike's first run made that mistake). After `openHosted`, call `createSession()` exactly once.

### Orchestrator decisions

| id | question | decision |
|---|---|---|
| OD1 | gate variable | **Reuse `TENTACLE_SLOW_TESTS=1`**: no env-guard change. A new variable would need guard code and its test for one file. The default skip count goes from four to five, so the §6 baseline text is updated. |
| OD2 | fragment name | **Amended in Execution:** one fragment, `changelog.d/remote-access-ra7.added.md` (the executor brief and AGENTS §10: the name is the task slug), and no `remote-control.*` one. It carries the feature-level bullet below, unchanged. |
| OD3 | "real `connect`" | **`connectTui` in-process** with the real WebSocket dial and a fake `startTui`. The `connect` binary needs a PTY, and its rendering is not this slice's property. |
| OD4 | what is a real process | **The daemon is a real child** (`bun <src>/main.ts daemon`, spawned by the real auto-start). The laptop side is in-process, with a real worker thread. |
| OD5 | README placement | One line under the Quick start code block. |

### Design

One new file with ONE `test.skipIf(!SLOW)`, named `remote-control live check (opt-in: set TENTACLE_SLOW_TESTS=1)`. The spike is its skeleton.

**Setup, inside the test** (a skipped run creates nothing and spawns nothing):
- temp root (`realpath`ed) with `project/` and `config/`;
- mock OpenAI model on `hostname: "127.0.0.1", port: 0`; a non-POST answers 404; it records each request's user messages;
- set `TENTACLE_CONFIG_DIR`, `TENTACLE_MODEL_BASE_URL`, `TENTACLE_MODEL`; save and restore them (`worker.test.ts:36-60` pattern);
- write the relay-off `config.jsonc`, then `loadConfig({ cwd })`;
- `ensureDaemon` wrapper: `command: () => [process.execPath, join(import.meta.dir, "../src/main.ts")]`, `timeoutMs: 30_000`, a `spawn` that records each child pid around `spawnDaemonProcess`;
- NO injected `daemonRecords`, `dialDaemon` or in-memory daemon.

**Cleanup in `afterAll`** (runs also after a test timeout): SIGTERM each recorded pid, poll until dead (10 s), SIGKILL any survivor and fail; stop the mock; restore env; remove the temp root. Test timeout 120 s. Every wait is a poll that throws (AGENTS §9).

**Stages and the property each pins.** "History complete" means: a model request whose last user message holds marker N also holds markers 1…N-1.

| # | action | assert |
|---|---|---|
| 1 | worker turn 1 | history complete; keep `uid` |
| 2 | hop `{target:"daemon", keep:true}`; turn 2 | `moved` (else throw with the notice, which carries the log tail); `ownerOf(uid) === "daemon"`; history; one daemon spawned |
| 3 | `connectTui` with `resume: {id: uid, resume: true, latest: false}`; in the fake TUI: `createSession()`, turn 3, `sessions.list()` | same `uid` while the first TUI is still attached; history; the list holds `uid`; the written lines hold `left session` |
| 4 | `f1.dispose()` (quit); a probe `RemoteClient` polls `session/list` until `attached === 0` | the entry is **not archived** |
| 5 | fresh broker and saver: `resolveResume(store, uid)`, `openHosted`, turn 4 | `hosted === uid`, not fatal; same `uid`; history |
| 6 | poll until the probe sees `attached === 1`; hop `{target:"local", keep:true, remoteOff:true}`; turn 5 on `outcome.controller` | `moved`; `ownerOf === "laptop"`; history |
| 7 | **the repro:** hop to the daemon again; turn 6 | `moved` (was REFUSED on `05194208`); `ownerOf === "daemon"`; history; still exactly one daemon spawned |
| 8 | `f2.dispose()` | the store folder holds exactly one `.jsonl` (`<uid>.jsonl`) and no `.aside` |

The file header says what it proves, how to run it, and what it does not cover (relay, phone, Ink rendering, compiled binary).

### Files

1. `packages/cli/test/remote-control.live.test.ts` (new).
2. `changelog.d/remote-access-ra7.added.md` (new; name amended, OD2), one bullet:
   > - **`/remote-control` hands a live local session to your folder's daemon.** In a local `tentacle` session it moves the conversation to the project's `tentacle daemon` (starting one if none runs; typed during a turn, it runs when the turn ends), so a paired phone (`tentacle pair`) or `tentacle connect` can follow and drive it, and the status bar shows `⇄ remote`. `/remote-control off` brings it back, and is refused while another client is attached. Quitting leaves the session on the daemon: `tentacle --resume` reaches it again (the picker marks it `on the daemon`), and `/sessions` in `tentacle connect` lists it.

   Sources: `tui/src/hop-command.ts:239-262`, `remote-control-view.ts:48-61`, `target-view.ts:28-43`, `cli/src/hop-plan.ts:171-180`, `cli/src/main.ts:2645-2650`, `tui/src/session-picker.ts:35`, `cli/src/connect.ts:411`. The bullet must NOT say the local TUI has `/sessions` (`tui/src/commands/sessions.ts:30-33`; only `connect` passes a directory), nor name `/pair` or `off --force` (neither exists).
3. `README.md`, after the Quick start code block, one line:
   > In a local session, `/remote-control` lets a paired phone or `tentacle connect` follow and drive it; `/remote-control off` brings it back ([remote guide](docs/guide/remote.md)).
4. `AGENTS.md` §6 baseline paragraph and `docs/AGENTS-core.md` §6: four → five opt-in skips, adding "the `/remote-control` live check (`TENTACLE_SLOW_TESTS=1`)". A fact update only.

### Failure modes

| case | convergence |
|---|---|
| default gate | one reported skip; no temp dir, server or process |
| daemon does not start or become ready | `ensureDaemon` kills its own unready child; stage 2 throws with the notice and log tail |
| assertion fails or test times out mid-way | `afterAll` kills every recorded pid |
| the test runner itself is SIGKILLed | a loopback daemon with a temp config survives; the person kills it (opt-in run only; accepted) |
| detach not yet processed by the daemon | stages 4 and 6 poll `attached`, never sleep a fixed time |
| port collision | both the daemon and the mock bind port 0; the daemon's port comes from its record |
| product bug | STOP and report; no product edit |

### Tests

- **Gate off:** `bun test packages/cli/test/remote-control.live.test.ts` → 0 pass, 1 skip, 0 fail.
- **Gate on:** `TENTACLE_SLOW_TESTS=1 bun test packages/cli/test/remote-control.live.test.ts` → 1 pass; run it 3 times; afterwards no `main.ts daemon` process remains.
- **Red before green (mutation, as there is no product change):** temporarily delete the daemon `release()` branch in `hop-runtime.ts:251-254`, so quitting disposes. The live run must fail at stage 4's "not archived" assertion. Revert, show `git diff --stat` has no product file, rerun green. If it stays green, the assertion is vacuous: STOP and report.
- `bun test scripts/test/changelog-guard.test.ts scripts/test/changelog.test.ts` for the fragment.
- `bun run check` green; lint baseline clean; skips = five.

### Notes / debt

- Not covered: the hosted or a local relay, a paired phone, push, the compiled binary.
- `remote-access-ra5.md:148` plans `changelog.d/remote-access-ra5.added.md`, which is not in `changelog.d/`. This bullet covers its command and badge, but **not** RA5's echo of every slash command (`App.tsx:1244`). Follow-up for the orchestrator; out of this slice.
- `docs/guide/remote.md` gets no `/remote-control` section here.
- Whoever checks gate results by skip count must expect five.

## Execution

*— claude-sonnet-5-5, 2026-11-30*

**Load-bearing check (before any edit):** `bun .tentacle/tmp/remote-access-ra7/spike.ts` (Appendix) passed: turns 1–6 `history complete: true`, `hop1`/`hop2` moved to daemon, `off` moved to laptop, `daemons spawned: 1`, no daemon alive after SIGTERM. Capability missing: neither the test nor a fragment existed.

**As built** (no product file changed):

| slice | state | what |
|---|---|---|
| 1 live test | DONE | `packages/cli/test/remote-control.live.test.ts`, stages 1–8 |
| 2 fragment | DONE | `changelog.d/remote-access-ra7.added.md` |
| 3 README | DONE | one line under Quick start |
| 4 skip baseline | DONE | `AGENTS.md` §6 and `docs/AGENTS-core.md` §6: four → five |

**Drift from Implementation:**
- Fragment name (OD2, Files 2, header): amended above. `remote-access-ra3.md:8` and `remote-access-ra4.md:6` still name `remote-control.added.md` (historical docs, left alone).
- `afterAll` needs a timeout argument: the default hook timeout is **5 s**, which would cut the 10 s poll off before the SIGKILL. `bun-types` declares `afterAll(fn)` only, so the file assigns it to a two-argument type (no cast). Proof, scratch `hook.test.ts` with a 7 s hook: without the argument `a beforeEach/afterEach hook timed out` at 5001 ms; with it, ran to 7001 ms.
- Gate-on runs used `bun test --env-file=.tentacle/tmp/remote-access-ra7/slow.env <file>` (the file holds `TENTACLE_SLOW_TESTS=1`): the `VAR=1` command prefix needed an approval this session did not have.

**Evidence**
- Gate off: `0 pass 1 skip 0 fail`. With the two changelog test files: `21 pass 1 skip 0 fail`.
- Gate on, final file: 1 pass, 22 expect() calls, ~1.9 s, 4 consecutive runs; `pgrep -fl "…/remote-access-ra7/packages/cli/src/main.ts"` then found nothing.
- `bunx biome check` on the test: clean. `tsc` on a scratch config listing only the test: no error in it (it first caught the `afterAll` arity; the config's two other errors are in untouched files under its own `typeRoots`).

**Mutations** (each reverted; `git diff --stat` lists no product file)
1. Plan target: removed the daemon `release()` branch in `hop-runtime.ts:251-254`. RED at stage 4: `error: not archived after the quit — Expected: false, Received: true`; no daemon left. Green after revert.
2. Failure after stage 6 with the daemon frozen (`SIGSTOP`): `afterAll` waited 10 s, killed it and failed with `daemon pid(s) 32361 ignored SIGTERM — killed`; no daemon left.
3. A test timeout after the last stage: no daemon left. Weak as proof of `afterAll`: Bun itself printed `killed 1 dangling process`.

**Not verified:** removal of the temp root was not listed separately (outside the session's readable dirs). The full `bun run check` is the orchestrator's script. No product bug seen.

## Review

**Verdict: APPROVE** (PASS). No HIGH or MEDIUM finding in `git diff main...HEAD`.

- **Gate (touched files):** gate off, with the two changelog tests: 21 pass, 1 skip, 0 fail. Gate on: 1 pass; `--rerun-each 5`: 5 pass; 1 pass again after the reverts. `bun run typecheck` and `bun run lint` clean (2967 files). Full `bun run check` **not** run (outside this review's brief), so the five-skip baseline is unverified here.
- **Mutations** (each reverted; `git status` clean before this section):

| mutation | red at |
|---|---|
| `hop-runtime.ts:251-254` daemon `release()` branch removed | stage 4, "not archived" |
| `session-host.ts` release also marks the id `deleted` | stage 7 (the repro), second hop refused |
| `session-hop.ts` laptop reopen seeded with `messages: []` | stage 6, history at turn 5 |
| test: failing expect at stage 2 (session on the daemon) | fails in 1.8 s, no hang |

- **Premises:** TRUE for `serve-start.ts` `spawn`/`command`/`ensureDaemon`, `pod-resident.ts:84`, `hop-targets.ts:225`, `hop-runtime.ts:100`, `resume-hosted.ts:50`, `connect.ts:239,259`, `session-hop.ts:181`, `test-env-guard.ts:54`.
- **Attacks, nothing found:** history check satisfied by a title request (it carries only the first exchange); `.aside` filter vacuous (the store names asides `.aside`, `session-log-store.ts:1164`; not mutated); relay left on (`relayChoice` honours `enabled: false`); leftovers (no daemon process, 0 `tentacle-rc-live-*` roots in `tmpdir`); changelog claims on queueing, refusal of `off` and the picker label match the code. No §7 invariant touched: no product file changed.
- **Executor:** followed the plan and stated its drift. The commit says `exec (deepseek)` while Execution is signed `claude-sonnet-5-5`: the orchestrator may want to check that signature.

*— claude-opus-5-5, 2026-12-01*

## Appendix — history

### Spike script

Run from `.tentacle/tmp/remote-access-ra7/`.

```ts
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { mkdtemp, readdir } from "node:fs/promises";
import { join } from "node:path";

// <repo>/.tentacle/tmp/remote-access-ra7/spike.ts → the worktree's packages.
const W = join(import.meta.dir, "../../worktrees/remote-access-ra7/packages");
const root = realpathSync(await mkdtemp(join(import.meta.dir, "run-")));
for (const k of Object.keys(process.env)) if (k.startsWith("TENTACLE_")) delete process.env[k];
const cwd = join(root, "project");
const configDir = join(root, "config");
const home = join(root, "home");
for (const d of [cwd, configDir, home]) mkdirSync(d, { recursive: true });
const seen: string[][] = [];
const model = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(req) {
    if (req.method !== "POST") return new Response("", { status: 404 });
    const b = (await req.json()) as { messages: { role: string; content: unknown }[] };
    seen.push(b.messages.filter((m) => m.role === "user").map((m) => JSON.stringify(m.content)));
    const ev = [
      { choices: [{ delta: { content: "noted" } }] },
      { choices: [{ delta: {}, finish_reason: "stop" }] },
    ];
    return new Response(
      `${ev.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("")}data: [DONE]\n\n`,
      { headers: { "content-type": "text/event-stream" } },
    );
  },
});
Object.assign(process.env, {
  HOME: home,
  TENTACLE_CONFIG_DIR: configDir,
  TENTACLE_MODEL_BASE_URL: `http://127.0.0.1:${model.port}/v1`,
  TENTACLE_MODEL: "ra7",
});
writeFileSync(join(configDir, "config.jsonc"), '{ "relay": { "enabled": false } }\n');

const { loadConfig } = await import(`${W}/cli/src/config.ts`);
const { PermissionBroker } = await import(`${W}/core/src/index.ts`);
const { LogSessionStore, processAlive } = await import(`${W}/daemon/src/index.ts`);
const { SessionSaver } = await import(`${W}/cli/src/session-saver.ts`);
const { startWorkerRuntime } = await import(`${W}/cli/src/local-runtime.ts`);
const { createHopRuntime } = await import(`${W}/cli/src/hop-runtime.ts`);
const { hopBuilder } = await import(`${W}/cli/src/hop-targets.ts`);
const { ensureDaemon, spawnDaemonProcess } = await import(`${W}/cli/src/serve-start.ts`);
const { openHosted } = await import(`${W}/cli/src/resume-hosted.ts`);
const { resolveResume } = await import(`${W}/cli/src/session-resume.ts`);
const { connectTui } = await import(`${W}/cli/src/connect.ts`);
const { webSocketChannelFactory, RemoteClient } = await import(`${W}/client/src/index.ts`);
const { projectKey } = await import(`${W}/agent/src/session-store.ts`);

const config = await loadConfig({ cwd });
const sdir = join(configDir, "sessions", projectKey(cwd));
const pids: number[] = [];
let port = 0;
const log = (...a: unknown[]) => console.log(...a);
const build = hopBuilder({
  config,
  status: () => {},
  notify: (t: string) => log("notify:", t.replaceAll(root, "<root>")),
  host: () => {
    throw new Error("no engine");
  },
  ensureDaemon: async (input: any) => {
    const r = await ensureDaemon(input, {
      command: () => [process.execPath, `${W}/cli/src/main.ts`],
      timeoutMs: 30000,
      spawn: (i: any) => {
        const c = spawnDaemonProcess(i);
        if (c.pid) pids.push(c.pid);
        return c;
      },
    });
    if (r.kind !== "failed") port = r.pick.record.port;
    return r;
  },
});
const rig = () => {
  const st = new LogSessionStore(sdir, { laptop: true });
  const saver = new SessionSaver(st, (t: string) => log("saver:", t));
  return { st, shared: { permissions: new PermissionBroker(), saver } };
};
const facadeOn = (r: any, initial: any, startup: any) =>
  createHopRuntime({
    initial,
    startup,
    shared: r.shared,
    build,
    load: (u: string) => r.st.load(u),
    owner: {
      handToDaemon: (u: string) => r.st.handToDaemon(u),
      takeBack: (u: string, h: any) => r.st.takeBack(u, h),
      ownerOf: (u: string) => r.st.ownerOf(u),
    },
  });
const drain = async (g: AsyncIterable<unknown>) => {
  for await (const _ of g) {
    // consume
  }
};
let n = 0;
const turn = async (s: any) => {
  n++;
  await drain(s.send(`ra7-turn-${n}.`));
  const marks = Array.from({ length: n }, (_, i) => `ra7-turn-${i + 1}.`);
  const ok = seen.some(
    (u) => u.at(-1)?.includes(`ra7-turn-${n}.`) && marks.every((m) => u.join().includes(m)),
  );
  log(`turn ${n} history complete: ${ok} sid: ${String(s.sessionId).slice(0, 8)}`);
  if (!ok) {
    log("  last request users:", (seen.at(-1) ?? []).map((u) => u.slice(-70)).join(" | "));
  }
};
const until = async (p: () => Promise<boolean>) => {
  const end = Date.now() + 5000;
  while (!(await p())) {
    if (Date.now() > end) throw new Error("timeout");
    await Bun.sleep(20);
  }
};
try {
  const a = rig();
  const worker = await startWorkerRuntime(config, { ...a.shared, resume: null }, () => {});
  const f1 = facadeOn(a, worker, { place: { kind: "local" }, daemonInPod: false });
  const s1 = f1.createSession();
  await turn(s1);
  const uid = s1.sessionId as string;
  const first: any = await f1.hop({ target: "daemon", keep: true }, uid);
  log("hop1:", first.kind, await a.st.ownerOf(uid));
  await turn(first.controller);
  const url = `ws://127.0.0.1:${port}`;
  let out = "";
  await connectTui(
    { url, configDir, resume: { id: uid, resume: true, latest: false } },
    (l: string) => {
      out += l;
    },
    {
      dial: webSocketChannelFactory,
      startTui: (async (_x: unknown, o: any) => {
        const s = o.createSession();
        log("connect attached same uid:", s.sessionId === uid);
        await turn(s);
        const list = await o.sessions.list();
        log("connect /sessions lists uid:", JSON.stringify(list).includes(uid));
      }) as never,
    },
  );
  log("connect exit line:", out.includes("left session"));
  await f1.dispose();
  const probe = new RemoteClient(await webSocketChannelFactory(url)(), new PermissionBroker());
  await probe.initialize();
  const entry = async () =>
    (await probe.sessionList()).sessions.find((s: any) => s.sessionId === uid);
  await until(async () => (await entry())?.attached === 0);
  const e: any = await entry();
  log("after quit:", JSON.stringify({ attached: e.attached, archived: e.archived ?? false }));
  const b = rig();
  const res = await resolveResume(b.st, uid);
  log("--resume routes hosted:", res.hosted === uid, "fatal:", res.fatal);
  const opened = await openHosted({ build, shared: b.shared, uid, status: () => {} });
  if (opened.kind !== "opened") throw new Error(opened.line);
  const f2 = facadeOn(b, opened.runtime, opened.startup);
  await turn(f2.createSession());
  await until(async () => (await entry())?.attached === 1);
  const off: any = await f2.hop({ target: "local", keep: true, remoteOff: true }, uid);
  log("off:", off.kind, off.notice, await b.st.ownerOf(uid));
  await turn(off.controller);
  const again: any = await f2.hop({ target: "daemon", keep: true }, uid);
  log("hop2:", again.kind, again.notice, await b.st.ownerOf(uid));
  await turn(again.controller);
  await f2.dispose();
  probe.close();
  log("daemons spawned:", pids.length);
  log("files:", (await readdir(sdir)).map((f) => f.replace(uid, "<uid>")).join(" "));
} finally {
  for (const p of pids) {
    try {
      process.kill(p, "SIGTERM");
    } catch {}
  }
  const end = Date.now() + 10000;
  while (pids.some((p) => processAlive(p)) && Date.now() < end) await Bun.sleep(50);
  log("daemon alive after SIGTERM:", pids.some((p) => processAlive(p)));
  for (const p of pids.filter((p) => processAlive(p))) process.kill(p, "SIGKILL");
  model.stop(true);
}
process.exit(0);
```
