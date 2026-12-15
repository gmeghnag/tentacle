/**
 * Opt-in live check for `/remote-control` (docs/feat/remote-access-ra7.md).
 *
 * What it proves, with a REAL daemon child process (`bun src/main.ts daemon`,
 * spawned by the real auto-start), a real worker thread, a real WebSocket and a
 * mock model: a local session moves to the daemon, `connect` attaches to it and
 * lists it, quitting detaches (never archives), `--resume` reaches it, it comes
 * back to the laptop, and it moves to the daemon AGAIN (the 29/11 repro). Every
 * turn's model request holds the whole history.
 *
 * Run: `TENTACLE_SLOW_TESTS=1 bun test packages/cli/test/remote-control.live.test.ts`
 *
 * Not covered: the relay (off here), a phone, push, Ink rendering, the
 * compiled binary.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { projectKey } from "@tentacle/agent";
import { RemoteClient, webSocketChannelFactory } from "@tentacle/client";
import { PermissionBroker, noticePlainText } from "@tentacle/core";
import { LogSessionStore, processAlive } from "@tentacle/daemon";
import type { SessionController } from "@tentacle/tui";
import { loadConfig } from "../src/config.ts";
import { type ConnectDeps, connectTui } from "../src/connect.ts";
import { type HopRuntime, type HopRuntimeDeps, createHopRuntime } from "../src/hop-runtime.ts";
import { hopBuilder } from "../src/hop-targets.ts";
import { startWorkerRuntime } from "../src/local-runtime.ts";
import { openHosted } from "../src/resume-hosted.ts";
import { ensureDaemon, spawnDaemonProcess } from "../src/serve-start.ts";
import { resolveResume } from "../src/session-resume.ts";
import { SessionSaver } from "../src/session-saver.ts";

const SLOW = process.env.TENTACLE_SLOW_TESTS === "1";
const MAIN = join(import.meta.dir, "../src/main.ts");
const ENV_KEYS = [
  "TENTACLE_CONFIG_DIR",
  "TENTACLE_MODEL_BASE_URL",
  "TENTACLE_MODEL",
  "TENTACLE_REMOTE_TOKEN",
] as const;

/** Poll `done` until it answers true; THROWS at the deadline (AGENTS §9). */
async function until(
  what: string,
  done: () => boolean | Promise<boolean>,
  timeoutMs = 10_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await done())) {
    if (Date.now() > deadline) {
      throw new Error(`timed out waiting for ${what}`);
    }
    await Bun.sleep(20);
  }
}

// Everything the test creates, undone in `afterAll` (which also runs after a
// failure or a test timeout). A skipped run leaves all of these empty.
const daemonPids: number[] = [];
const cleanups: (() => unknown)[] = [];

// `bun-types` declares no timeout for a hook, but the runtime reads one. It is
// needed: the default (5 s) would cut the 10 s poll off before the SIGKILL.
const afterAllWithin: (hook: () => Promise<void>, timeoutMs: number) => void = afterAll;

afterAllWithin(async () => {
  for (const pid of daemonPids) {
    if (processAlive(pid)) {
      process.kill(pid, "SIGTERM");
    }
  }
  let survivors: number[] = [];
  try {
    await until("the daemons to exit", () => !daemonPids.some((pid) => processAlive(pid)));
  } catch {
    survivors = daemonPids.filter((pid) => processAlive(pid));
    for (const pid of survivors) {
      process.kill(pid, "SIGKILL");
    }
  }
  for (const cleanup of cleanups.reverse()) {
    await cleanup();
  }
  if (survivors.length > 0) {
    throw new Error(`daemon pid(s) ${survivors.join(", ")} ignored SIGTERM — killed`);
  }
}, 30_000);

/** A mock OpenAI endpoint; `requests` holds each request's user messages. */
function mockModel(): { url: string; requests: string[][]; stop: () => void } {
  const requests: string[][] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      if (req.method !== "POST") {
        return new Response("", { status: 404 });
      }
      const body = (await req.json()) as { messages: { role: string; content: unknown }[] };
      requests.push(
        body.messages.filter((m) => m.role === "user").map((m) => JSON.stringify(m.content)),
      );
      const events = [
        { choices: [{ delta: { content: "noted" } }] },
        { choices: [{ delta: {}, finish_reason: "stop" }] },
      ];
      const sse = events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("");
      return new Response(`${sse}data: [DONE]\n\n`, {
        headers: { "content-type": "text/event-stream" },
      });
    },
  });
  return {
    url: `http://127.0.0.1:${server.port}/v1`,
    requests,
    stop: () => {
      server.stop(true);
    },
  };
}

describe("remote-control live check (opt-in: set TENTACLE_SLOW_TESTS=1)", () => {
  test.skipIf(!SLOW)(
    "remote-control live check (opt-in: set TENTACLE_SLOW_TESTS=1)",
    async () => {
      const root = realpathSync(await mkdtemp(join(tmpdir(), "tentacle-rc-live-")));
      cleanups.push(() => rm(root, { recursive: true, force: true }));
      const cwd = join(root, "project");
      const configDir = join(root, "config");
      mkdirSync(cwd);
      mkdirSync(configDir);
      const model = mockModel();
      cleanups.push(model.stop);

      const saved = ENV_KEYS.map((key) => [key, process.env[key]] as const);
      cleanups.push(() => {
        for (const [key, value] of saved) {
          if (value === undefined) {
            delete process.env[key];
          } else {
            process.env[key] = value;
          }
        }
      });
      process.env.TENTACLE_CONFIG_DIR = configDir;
      process.env.TENTACLE_MODEL_BASE_URL = model.url;
      process.env.TENTACLE_MODEL = "ra7";
      // OD2 reversed (docs/fix/remote-control-start.md), LIVE: the daemon this
      // test starts inherits this token through the environment, the hop's own
      // dial presents it through the same factory `connect` uses, and a daemon
      // dialled without it would refuse the upgrade.
      process.env.TENTACLE_REMOTE_TOKEN = "rc-live-t0ken";
      const tokenOpts = { token: "rc-live-t0ken" } as const;
      // The relay stays off: nothing leaves loopback.
      writeFileSync(join(configDir, "config.jsonc"), '{ "relay": { "enabled": false } }\n');
      const config = await loadConfig({ cwd });
      const storeDir = join(configDir, "sessions", projectKey(cwd));

      let spawned = 0;
      let port: number | undefined;
      const notices: string[] = [];
      // NO injected daemon records, dialler or in-memory daemon: the real ones.
      const build: HopRuntimeDeps["build"] = hopBuilder({
        config,
        status: () => {},
        notify: (text) => {
          notices.push(noticePlainText(text));
        },
        host: () => {
          throw new Error("no engine in this check");
        },
        ensureDaemon: async (input) => {
          const result = await ensureDaemon(input, {
            // Under `bun test` the default would re-run the test runner, not `main.ts`.
            command: () => [process.execPath, MAIN],
            noProgressMs: 30_000,
            spawn: (spawnInput) => {
              const child = spawnDaemonProcess(spawnInput);
              spawned++;
              if (child.pid !== undefined) {
                daemonPids.push(child.pid);
              }
              return child;
            },
          });
          if (result.kind !== "failed") {
            port = result.pick.record.port;
          }
          return result;
        },
      });

      /** A laptop: its own store, saver and broker. */
      const laptop = () => {
        const store = new LogSessionStore(storeDir, { laptop: true });
        const saver = new SessionSaver(store, (text) => {
          notices.push(noticePlainText(text));
        });
        return { store, shared: { permissions: new PermissionBroker(), saver } };
      };
      const facadeOn = (
        rig: ReturnType<typeof laptop>,
        initial: HopRuntimeDeps["initial"],
        startup: HopRuntimeDeps["startup"],
      ): HopRuntime =>
        createHopRuntime({
          initial,
          startup,
          shared: rig.shared,
          build,
          load: (uid) => rig.store.load(uid),
          owner: {
            handToDaemon: (uid, carry) => rig.store.handToDaemon(uid, carry),
            takeBack: (uid, head) => rig.store.takeBack(uid, head),
            ownerOf: (uid) => rig.store.hopOwner(uid),
          },
        });

      const marks: string[] = [];
      /** One turn; its model request must hold every earlier turn's marker too. */
      const turn = async (session: SessionController): Promise<void> => {
        const mark = `ra7-turn-${marks.length + 1}.`;
        marks.push(mark);
        for await (const _ of session.send(mark)) {
          // Drain the turn.
        }
        const complete = model.requests.some(
          (users) =>
            users.at(-1)?.includes(mark) === true && marks.every((m) => users.join().includes(m)),
        );
        expect(complete, `history complete at ${mark}`).toBe(true);
      };
      const hopped = async (
        facade: HopRuntime,
        spec: Parameters<HopRuntime["hop"]>[0],
        uid: string,
      ) => {
        const outcome = await facade.hop(spec, uid);
        if (outcome.kind !== "moved") {
          // The notice carries the daemon log's tail when the start failed.
          throw new Error(outcome.notice);
        }
        return outcome.controller;
      };

      // 1. A local worker turn.
      const a = laptop();
      const worker = await startWorkerRuntime(config, { ...a.shared, resume: null }, () => {});
      if (worker === null) {
        throw new Error("the worker did not start");
      }
      const f1 = facadeOn(a, worker, { place: { kind: "local" }, daemonInPod: false });
      cleanups.push(() => f1.dispose().catch(() => {}));
      const first = f1.createSession();
      await turn(first);
      const uid = first.sessionId;
      if (typeof uid !== "string") {
        throw new Error("the first session has no uid");
      }

      // 2. Move to the daemon (auto-started).
      await turn(await hopped(f1, { target: "daemon", keep: true }, uid));
      expect(await a.store.ownerOf(uid)).toBe("daemon");
      expect(spawned).toBe(1);
      if (port === undefined) {
        throw new Error("the daemon has no port");
      }
      const url = `ws://127.0.0.1:${port}`;

      // 3. `connect --resume <uid>` while the first TUI is still attached.
      let written = "";
      let connected = false;
      const startTui = (async (_agent, options) => {
        const session = options.createSession?.();
        if (session === undefined || options.sessions === undefined) {
          throw new Error("connect gave the TUI no session or no directory");
        }
        expect(session.sessionId).toBe(uid);
        await turn(session);
        const list = await options.sessions.list();
        expect(list.sessions.map((s) => s.id)).toContain(uid);
        connected = true;
      }) satisfies ConnectDeps["startTui"];
      await connectTui(
        { url, configDir, ...tokenOpts, resume: { id: uid, resume: true, latest: false } },
        (line) => {
          written += line;
        },
        { dial: webSocketChannelFactory, startTui },
      );
      expect(connected).toBe(true);
      expect(written).toContain(`tentacle attach ${url} --resume ${uid}\n`);

      // 4. Quit the first TUI: it DETACHES, the session is not archived.
      await f1.dispose();
      const probe = new RemoteClient(
        await webSocketChannelFactory(url, tokenOpts)(),
        new PermissionBroker(),
      );
      cleanups.push(() => probe.close());
      await probe.initialize();
      const entry = async () =>
        (await probe.sessionList()).sessions.find((s) => s.sessionId === uid);
      await until("the quit to detach", async () => (await entry())?.attached === 0);
      expect((await entry())?.archived, "not archived after the quit").toBe(false);

      // 5. `--resume <uid>` reaches it on the daemon.
      const b = laptop();
      const resolution = await resolveResume(b.store, uid);
      expect(resolution.fatal).toBe(false);
      expect(resolution.hosted).toBe(uid);
      const opened = await openHosted({ build, shared: b.shared, uid, status: () => {} });
      if (opened.kind !== "opened") {
        throw new Error(opened.line);
      }
      const f2 = facadeOn(b, opened.runtime, opened.startup);
      cleanups.push(() => f2.dispose().catch(() => {}));
      // Exactly once: after `openHosted` this IS the attached session.
      const resumed = f2.createSession();
      expect(resumed.sessionId).toBe(uid);
      await turn(resumed);

      // 6. `/remote-control off`: back to the laptop.
      await until("the resume to attach", async () => (await entry())?.attached === 1);
      await turn(await hopped(f2, { target: "local", keep: true, remoteOff: true }, uid));
      expect(await b.store.ownerOf(uid)).toBe("laptop");

      // 7. The repro: expose it again (REFUSED, "archived", on `05194208`).
      await turn(await hopped(f2, { target: "daemon", keep: true }, uid));
      expect(await b.store.ownerOf(uid)).toBe("daemon");
      expect(spawned).toBe(1);

      // 8. One log, nothing set aside.
      await f2.dispose();
      const files = await readdir(storeDir);
      expect(files.filter((f) => f.endsWith(".jsonl"))).toEqual([`${uid}.jsonl`]);
      expect(files.filter((f) => f.endsWith(".aside"))).toEqual([]);
      expect(marks).toHaveLength(6);
    },
    120_000,
  );
});
